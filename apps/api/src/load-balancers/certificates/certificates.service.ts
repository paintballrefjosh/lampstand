import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { groupMemberships, groupModuleAccess, groups, lbCertificates, lbEndpoints, users } from "../../db/schema";
import { DB, type Db } from "../../db/db.module";
import { ClusterJobs } from "../../cluster/cluster-jobs.service";
import { NotificationsService } from "../../notifications/notifications.service";
import { SettingsService } from "../../settings/settings.service";
import { decryptStoredSecret, encryptSecret } from "../../settings/crypto";
import { maintenanceActive } from "../../monitors/maintenance";
import { type LbCertificate, type LbCertificateInput } from "@lampstand/shared";
import { AcmeService } from "../acme/acme.service";
import { describeAcmeError } from "../acme/issuer";
import { ClusterBusyError, withClusterLease, type ClusterLease } from "../shared/cluster-lease";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import { LoadBalancerSettings } from "../core/load-balancer-settings.service";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { CertificateDeployer, type NodeCertState } from "./certificate-deployer";
import {
  BUSY_RETRY_MS,
  CERT_CLAIM_MS,
  certificateProblems,
  problemText,
  renewalDue,
  retryDelayMs,
} from "./certificate-rules";
import { NodeChallengePublisher } from "./challenge-publisher";
import type { CertNode } from "./node-clients";

export type LbCertificateRow = typeof lbCertificates.$inferSelect;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The kind the administrators' alerts use (declared in packages/shared/src/schemas/notification.ts). */
export const CERTIFICATE_NOTIFICATION_KIND = "loadbalancers.certificate";
const CERT_JOB = "loadbalancer-certificates";
const CHECK_JOB = "loadbalancer-certificate-check";

/** The API's view of a row: no key, no certificate text. */
export function toLbCertificate(row: LbCertificateRow): LbCertificate {
  return {
    id: row.id,
    clusterId: row.clusterId,
    names: row.names,
    method: row.method,
    status: row.status,
    lastError: row.lastError ?? null,
    notBefore: row.notBefore ? row.notBefore.toISOString() : null,
    notAfter: row.notAfter ? row.notAfter.toISOString() : null,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    nodes: row.nodeState ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const sortedKey = (names: string[]): string => [...names].sort().join(",");

/**
 * Certificates of a cluster (docs/load-balancers.md, section 6): issuing, renewing, deploying to every node, checking what
 * the nodes serve, and telling the administrators when something needs them.
 *
 * Every change that touches a node or asks the authority runs inside the cluster lease. A certificate row is claimed with a
 * conditional update on `claimed_until` (database clock) before any work, so two nodes never issue the same one.
 */
@Injectable()
export class LoadBalancerCertificates implements OnModuleInit {
  private readonly logger = new Logger(LoadBalancerCertificates.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly nodes: LoadBalancerNodes,
    private readonly factory: DataplaneFactory,
    private readonly acme: AcmeService,
    private readonly deployer: CertificateDeployer,
    private readonly siteSettings: LoadBalancerSettings,
    private readonly site: SettingsService,
    private readonly jobs: ClusterJobs,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: CERT_JOB, everyMs: 10 * MINUTE, initialDelayMs: 2 * MINUTE, run: () => this.runDue() });
    this.jobs.register({ name: CHECK_JOB, everyMs: DAY, initialDelayMs: 15 * MINUTE, run: () => this.checkAll() });
  }

  // ---- routes ---------------------------------------------------------------------------------------------------------

  async list(clusterId: string): Promise<LbCertificate[]> {
    await this.nodes.clusterRow(clusterId);
    const rows = await this.db.select().from(lbCertificates).where(eq(lbCertificates.clusterId, clusterId)).orderBy(asc(lbCertificates.createdAt));
    return rows.map(toLbCertificate);
  }

  async create(clusterId: string, input: LbCertificateInput): Promise<LbCertificate> {
    await this.nodes.clusterRow(clusterId);
    if (input.method === "dns-01") {
      const s = await this.siteSettings.read();
      if (s.cloudflareToken !== "[saved]") throw new BadRequestException("Save the Cloudflare token in the load balancer settings first, or validate with HTTP-01.");
    }
    const existing = await this.db.select({ names: lbCertificates.names }).from(lbCertificates).where(eq(lbCertificates.clusterId, clusterId));
    if (existing.some((r) => sortedKey(r.names) === sortedKey(input.names))) {
      throw new ConflictException("A certificate for these names already exists on this cluster.");
    }
    const [row] = await this.db
      .insert(lbCertificates)
      .values({ clusterId, names: input.names, method: input.method, status: "pending", attempts: 0, nextAttemptAt: null })
      .returning();
    const id = row!.id;
    if (await this.claim(id)) this.inBackground(id);
    return toLbCertificate(await this.rowById(id));
  }

  /** Issues again now (a renewal before it is due, or after a failure). Refused while another try holds the row. */
  async renew(certId: string): Promise<LbCertificate> {
    await this.rowById(certId);
    if (!(await this.claim(certId))) throw new ConflictException("This certificate is being issued right now.");
    this.inBackground(certId);
    return toLbCertificate(await this.rowById(certId));
  }

  /**
   * Removes the certificate from every node (inside the cluster lease), then the row. Refused while an endpoint uses it. If a
   * node keeps the file, the row stays so the removal can be tried again.
   */
  async delete(certId: string): Promise<{ id: string }> {
    const row = await this.rowById(certId);
    const used = await this.db.select({ id: lbEndpoints.id }).from(lbEndpoints).where(eq(lbEndpoints.certificateId, certId)).limit(1);
    if (used.length > 0) throw new ConflictException("An endpoint uses this certificate. Point the endpoint at another certificate first.");
    if (row.claimedUntil && row.claimedUntil.getTime() > Date.now()) throw new ConflictException("This certificate is being issued right now.");

    return withClusterLease(this.db, row.clusterId, async (lease) => {
      const cluster = await this.nodes.getCluster(row.clusterId);
      const failed = await this.deployer.remove(cluster.nodes, certId, row.nodeState ?? [], lease);
      if (failed.length > 0) {
        const failedIds = new Set(failed.map((f) => f.nodeId));
        const states: NodeCertState[] = (row.nodeState ?? []).map((s) =>
          failedIds.has(s.nodeId) ? s : { ...s, deployed: false, serving: null, storageName: null, checkedAt: new Date().toISOString() },
        );
        await this.db.update(lbCertificates).set({ nodeState: states }).where(eq(lbCertificates.id, certId));
        throw new BadGatewayException(
          `The certificate file is still on ${failed.map((f) => `${f.name} (${f.message})`).join("; ")}. The certificate was kept; try again when the node is reachable.`,
        );
      }
      await this.db.delete(lbCertificates).where(eq(lbCertificates.id, certId));
      return { id: certId };
    });
  }

  // ---- issuing ----------------------------------------------------------------------------------------------------------

  private async rowById(id: string): Promise<LbCertificateRow> {
    const [row] = await this.db.select().from(lbCertificates).where(eq(lbCertificates.id, id)).limit(1);
    if (!row) throw new NotFoundException("No such certificate");
    return row;
  }

  /** Takes the row for one try: a conditional update that only one caller wins (database clock). */
  private async claim(id: string): Promise<boolean> {
    const won = await this.db
      .update(lbCertificates)
      // The window is CERT_CLAIM_MS (20 minutes); the database clock judges it.
      .set({ status: "issuing", claimedUntil: sql`now() + interval '20 minutes'`, updatedAt: new Date() })
      .where(and(eq(lbCertificates.id, id), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))))
      .returning({ id: lbCertificates.id });
    return won.length === 1;
  }

  /** Issues that create and renew started in this process and have not finished yet. */
  private readonly running = new Set<Promise<void>>();

  private inBackground(id: string): void {
    const run = this.issueClaimed(id)
      .catch((err: unknown) => this.logger.warn(`certificate ${id}: ${(err as Error).message}`))
      .finally(() => this.running.delete(run));
    this.running.add(run);
  }

  /** Resolves when the issues started by this process have finished (the tests wait for them; shutdown may too). */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  /**
   * One try for a claimed row: issue (holding the cluster lease for the whole validation), store the key encrypted, deploy to
   * every node, check the nodes. A failure is recorded with the next wait; a busy cluster is asked again soon.
   */
  async issueClaimed(id: string): Promise<void> {
    let row: LbCertificateRow;
    try {
      row = await this.rowById(id);
    } catch {
      return; // deleted while it waited
    }
    const hadCertificate = row.certPem !== null;
    try {
      await withClusterLease(this.db, row.clusterId, async (lease) => {
        const cluster = await this.nodes.getCluster(row.clusterId);
        const publisher = new NodeChallengePublisher(cluster.nodes, this.factory);
        const issued = await this.acme.issue(row.names, row.method, publisher);
        const keyEnc = encryptSecret(issued.privateKeyPem);
        await this.db
          .update(lbCertificates)
          .set({
            certPem: issued.fullchainPem,
            keyEnc,
            notBefore: issued.notBefore,
            notAfter: issued.notAfter,
            status: "issued",
            attempts: 0,
            lastError: issued.warnings.length > 0 ? `Clean-up: ${issued.warnings.join("; ")}` : null,
            nextAttemptAt: null,
            claimedUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(lbCertificates.id, id));
        const states = await this.deployer.deploy(
          cluster.nodes,
          { id, names: row.names, fullchainPem: issued.fullchainPem, privateKeyPem: issued.privateKeyPem },
          row.nodeState ?? [],
          lease,
        );
        await this.db.update(lbCertificates).set({ nodeState: states }).where(eq(lbCertificates.id, id));
      });
    } catch (err) {
      if (err instanceof ClusterBusyError) {
        await this.db
          .update(lbCertificates)
          .set({ status: hadCertificate ? "issued" : "pending", claimedUntil: null, nextAttemptAt: new Date(Date.now() + BUSY_RETRY_MS), updatedAt: new Date() })
          .where(eq(lbCertificates.id, id));
      } else {
        const attempts = row.attempts + 1;
        const message = describeAcmeError(err);
        await this.db
          .update(lbCertificates)
          .set({
            status: hadCertificate ? "issued" : "failed",
            attempts,
            lastError: message || "The certificate could not be issued.",
            nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)),
            claimedUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(lbCertificates.id, id));
      }
    }
    await this.alert(id).catch((err: unknown) => this.logger.warn(`certificate alert ${id}: ${(err as Error).message}`));
  }

  // ---- jobs -------------------------------------------------------------------------------------------------------------

  /** Every 10 minutes on the leader: rows stuck "issuing" after a restart go back, due rows are issued, alerts are checked. */
  async runDue(): Promise<void> {
    await this.db
      .update(lbCertificates)
      .set({ status: "pending", claimedUntil: null, lastError: "The last try was interrupted before it finished; trying again.", updatedAt: new Date() })
      .where(and(eq(lbCertificates.status, "issuing"), isNull(lbCertificates.certPem), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))));
    await this.db
      .update(lbCertificates)
      .set({ status: "issued", claimedUntil: null, lastError: "The last renewal was interrupted before it finished; trying again.", updatedAt: new Date() })
      .where(and(eq(lbCertificates.status, "issuing"), isNotNull(lbCertificates.certPem), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))));

    const now = new Date();
    const candidates = await this.db
      .select()
      .from(lbCertificates)
      .where(and(inArray(lbCertificates.status, ["pending", "failed", "issued"]), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))));
    for (const row of candidates) {
      if (row.nextAttemptAt && row.nextAttemptAt.getTime() > now.getTime()) continue;
      if (row.certPem && !renewalDue(row.notBefore, row.notAfter, now)) continue;
      if (await this.claim(row.id)) await this.issueClaimed(row.id);
    }
    for (const row of await this.db.select({ id: lbCertificates.id }).from(lbCertificates)) {
      await this.alert(row.id).catch((err: unknown) => this.logger.warn(`certificate alert ${row.id}: ${(err as Error).message}`));
    }
  }

  /** Daily: every issued certificate is checked on every node; a node that lacks or does not serve it gets it again. */
  async checkAll(): Promise<void> {
    const clusters = await this.nodes.listClusters();
    for (const cluster of clusters) {
      const rows = await this.db
        .select()
        .from(lbCertificates)
        .where(and(eq(lbCertificates.clusterId, cluster.id), isNotNull(lbCertificates.certPem), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))));
      for (const row of rows) {
        try {
          await this.checkOne(row, cluster.nodes);
        } catch (err) {
          this.logger.warn(`certificate check ${row.id}: ${(err as Error).message}`);
        }
      }
    }
  }

  /**
   * Checks one certificate on every node now, without issuing again: a node that serves it is recorded as holding it, a node
   * that does not gets the file again. Answers the row as it is afterwards.
   */
  async recheck(certId: string): Promise<LbCertificate> {
    const row = await this.rowById(certId);
    if (!row.certPem) throw new BadRequestException("This certificate has not been issued yet, so there is nothing to check.");
    if (row.claimedUntil && row.claimedUntil.getTime() > Date.now()) throw new ConflictException("This certificate is being issued right now.");
    const cluster = await this.nodes.getCluster(row.clusterId);
    try {
      await this.checkOne(row, cluster.nodes);
    } catch (err) {
      if (err instanceof ClusterBusyError) throw new ConflictException("The cluster is being changed right now. Try again in a moment.");
      throw err;
    }
    return toLbCertificate(await this.rowById(certId));
  }

  /**
   * Re-checks every issued certificate of a cluster for a caller that already holds the cluster lease (an apply, which has just
   * resynced a degraded node). A failure is logged and left to the daily check: it must not stop the apply.
   */
  async recheckCluster(clusterId: string, lease: ClusterLease): Promise<void> {
    const cluster = await this.nodes.getCluster(clusterId);
    const rows = await this.db
      .select()
      .from(lbCertificates)
      .where(and(eq(lbCertificates.clusterId, clusterId), isNotNull(lbCertificates.certPem), or(isNull(lbCertificates.claimedUntil), lt(lbCertificates.claimedUntil, sql`now()`))));
    for (const row of rows) {
      try {
        await this.checkOne(row, cluster.nodes, lease);
      } catch (err) {
        this.logger.warn(`certificate re-check ${row.id}: ${(err as Error).message}`);
      }
    }
  }

  private async checkOne(row: LbCertificateRow, nodes: CertNode[], held?: ClusterLease): Promise<void> {
    if (!row.certPem) return;
    const cert = { id: row.id, names: row.names, fullchainPem: row.certPem, privateKeyPem: this.keyOf(row) };
    let states = await this.deployer.checkAll(nodes, cert, row.nodeState ?? []);
    const redo = states.filter((s) => !s.deployed || s.serving === false).map((s) => s.nodeId);
    if (redo.length > 0) {
      const again = nodes.filter((n) => redo.includes(n.id));
      try {
        const fresh = held
          ? await this.deployer.deploy(again, cert, states, held)
          : await withClusterLease(this.db, row.clusterId, (lease) => this.deployer.deploy(again, cert, states, lease));
        states = states.map((s) => fresh.find((f) => f.nodeId === s.nodeId) ?? s);
      } catch (err) {
        if (!(err instanceof ClusterBusyError)) throw err;
      }
    }
    await this.db.update(lbCertificates).set({ nodeState: states }).where(eq(lbCertificates.id, row.id));
    await this.alert(row.id);
  }

  /** The private key of a row, decrypted for the one use that needs it: writing the file to a node. */
  private keyOf(row: LbCertificateRow): string {
    if (!row.keyEnc) throw new Error("The stored certificate has no key.");
    return decryptStoredSecret(row.keyEnc, "the certificate key");
  }

  // ---- alerts -----------------------------------------------------------------------------------------------------------

  /**
   * Tells the load balancer administrators about the problems of one certificate, once per change of problem. The problem key
   * is claimed in `alerted_problem` with a conditional update, so two nodes never send the same notice. Maintenance mode
   * silences the notice without recording it, so it is sent when maintenance ends.
   */
  async alert(certId: string): Promise<void> {
    const row = await this.rowById(certId).catch(() => null);
    if (!row) return;
    const problems = certificateProblems({
      attempts: row.attempts,
      lastError: row.lastError,
      notAfter: row.notAfter,
      issued: row.certPem !== null,
      now: new Date(),
      nodes: (row.nodeState ?? []).map((n) => ({ nodeId: n.nodeId, serving: n.serving })),
    });
    const key = problems.join(",");
    if (key === row.alertedProblem) return;
    if (key === "") {
      await this.db.update(lbCertificates).set({ alertedProblem: "" }).where(and(eq(lbCertificates.id, certId), eq(lbCertificates.alertedProblem, row.alertedProblem)));
      return;
    }
    if (await maintenanceActive(this.site)) return;
    const won = await this.db
      .update(lbCertificates)
      .set({ alertedProblem: key })
      .where(and(eq(lbCertificates.id, certId), eq(lbCertificates.alertedProblem, row.alertedProblem)))
      .returning({ id: lbCertificates.id });
    if (won.length === 0) return;
    const recipients = await this.administrators();
    for (const problem of problems) {
      const text = problemText(problem, row.names, row.attempts, row.lastError, row.notAfter);
      await this.notifications.createMany(recipients.map((userId) => ({ recipientUserId: userId, kind: CERTIFICATE_NOTIFICATION_KIND, title: text.title, body: text.body, link: "/load-balancers" })));
    }
  }

  /** Members of the admin group and of any group with the load balancer module at admin tier. */
  async administrators(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(groupMemberships, eq(groupMemberships.userId, users.id))
      .innerJoin(groups, eq(groups.id, groupMemberships.groupId))
      .leftJoin(groupModuleAccess, and(eq(groupModuleAccess.groupId, groups.id), eq(groupModuleAccess.moduleKey, "loadbalancers"), eq(groupModuleAccess.tier, "admin")))
      .where(and(eq(users.isActive, true), isNull(users.deletedAt), or(eq(groups.name, "admin"), isNotNull(groupModuleAccess.groupId))));
    return rows.map((r) => r.id);
  }
}
