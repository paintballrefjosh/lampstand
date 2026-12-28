import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { desc, eq } from "drizzle-orm";
import type { LbApply, LbPlan } from "@lampstand/shared";
import { encryptSecret } from "../../settings/crypto";
import { DB, type Db } from "../../db/db.module";
import { lbApplies, lbBackends, lbCertificates, lbClusters, lbEndpoints, lbNodes, users } from "../../db/schema";
import { withClusterLease } from "../shared/cluster-lease";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { LoadBalancerChecks } from "../status/load-balancer-checks.service";
import { LoadBalancerCertificates } from "../certificates/certificates.service";
import { DataplaneNodeOps, readSnapshot } from "./routing-node-ops";
import { runApply, errorText, type ApplyPorts, type ApplyStore, type EndpointState } from "./routing-apply";
import { desiredRoutes, endpointNotes, type CertificateRow, type EndpointRow } from "./routing-desired";
import { planCluster } from "./routing-planner";
import type { DesiredBackend, NodeSnapshot, PlanInput, PlanNodeInput, PlanOutput } from "./routing-model";

type NodeRow = typeof lbNodes.$inferSelect;
type CertRow = typeof lbCertificates.$inferSelect;
type ApplyRow = typeof lbApplies.$inferSelect;

/** The applied items of the last successful apply: per node id, the managed items the node was left with. */
export interface AppliedState {
  version: 1;
  nodes: Record<string, Record<string, string>>;
}

export function parseAppliedState(raw: unknown): Record<string, Record<string, string>> | null {
  if (!raw || typeof raw !== "object") return null;
  const nodes = (raw as { nodes?: unknown }).nodes;
  if (!nodes || typeof nodes !== "object") return null;
  return nodes as Record<string, Record<string, string>>;
}

export interface Actor {
  id: string;
  name: string | null;
}

export interface BuiltPlan {
  input: PlanInput;
  output: PlanOutput;
  endpoints: EndpointState[];
}

export function toLbPlan(output: PlanOutput): LbPlan {
  return { generatedAt: new Date().toISOString(), planId: output.planId, nodes: output.nodes, blockers: output.blockers };
}

export function toLbApply(row: ApplyRow, startedByName: string | null): LbApply {
  return {
    id: row.id,
    clusterId: row.clusterId,
    status: row.status,
    startedByName,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    error: row.error,
    log: row.log,
  };
}

const PLAN_OUT_OF_DATE = "The plan is out of date: the cluster, a node or the saved configuration changed since it was made. Plan again, then apply.";

/**
 * Plan and apply (docs/load-balancers.md, section 5). A plan reads every node and compares it with the desired state; it
 * changes nothing. An apply first resyncs degraded nodes, runs the node checks, rebuilds the plan and refuses it when the
 * planId has changed or blockers remain. Then, inside the cluster lease, it records the run and returns it at once; the
 * nodes are changed in the background (routing-apply.ts).
 */
@Injectable()
export class LoadBalancerRoutingPlan {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly factory: DataplaneFactory,
    private readonly checks: LoadBalancerChecks,
    private readonly certificates: LoadBalancerCertificates,
  ) {}

  async plan(clusterId: string): Promise<LbPlan> {
    return toLbPlan((await this.buildPlan(clusterId)).output);
  }

  /** The plan with its input (the apply re-plans one node from it) and the endpoint states an apply would set. */
  async buildPlan(clusterId: string): Promise<BuiltPlan> {
    const cluster = await this.clusterRow(clusterId);
    const nodes = await this.db.select().from(lbNodes).where(eq(lbNodes.clusterId, clusterId));
    const sorted = [...nodes].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    const backendRows = await this.db.select().from(lbBackends).where(eq(lbBackends.clusterId, clusterId));
    const endpointRows = await this.db
      .select({ endpoint: lbEndpoints, backendName: lbBackends.name })
      .from(lbEndpoints)
      .innerJoin(lbBackends, eq(lbBackends.id, lbEndpoints.backendId))
      .where(eq(lbEndpoints.clusterId, clusterId));
    const certRows = await this.db.select().from(lbCertificates).where(eq(lbCertificates.clusterId, clusterId));

    const nodeIds = sorted.map((n) => n.id);
    const certificates: CertificateRow[] = certRows.map((c: CertRow) => ({
      id: c.id,
      names: c.names,
      status: c.status,
      deployedEverywhere: nodeIds.every((id) => (c.nodeState ?? []).some((n) => n.nodeId === id && n.deployed)),
    }));
    const endpoints: EndpointRow[] = endpointRows.map((r) => ({
      id: r.endpoint.id,
      domain: r.endpoint.domain,
      aliases: r.endpoint.aliases,
      pathPrefix: r.endpoint.pathPrefix,
      backendName: r.backendName,
      https: r.endpoint.https,
      redirectHttp: r.endpoint.redirectHttp,
      certificateId: r.endpoint.certificateId,
    }));
    const routes = desiredRoutes(endpoints, certificates);
    const backends: DesiredBackend[] = backendRows.map((b) => ({
      name: b.name,
      balance: b.balance,
      healthCheck: b.healthCheck,
      tls: b.tls,
      servers: b.servers,
    }));

    const nodeInputs: PlanNodeInput[] = [];
    for (const node of sorted) nodeInputs.push(await this.nodeInput(node));
    const input: PlanInput = { backends, routes, applied: parseAppliedState(cluster.appliedState), nodes: nodeInputs };
    const output = planCluster(input);
    for (const b of backends) {
      if (b.healthCheck.expectStatus !== null) {
        output.blockers.push(`backend ${b.name}: an expected HTTP status is not supported yet; clear it to continue`);
      }
    }
    const endpointStates: EndpointState[] = [...endpointNotes(routes)].map(([id, lastError]) => ({ id, state: "live", lastError }));
    return { input, output, endpoints: endpointStates };
  }

  /** Runs the apply. Resolves with the run at once; the nodes are changed afterwards, under the same lease. */
  apply(clusterId: string, planId: string, actor: Actor): Promise<LbApply> {
    return new Promise<LbApply>((resolve, reject) => {
      withClusterLease(this.db, clusterId, async (lease) => {
        let built: BuiltPlan;
        let row: ApplyRow;
        try {
          await this.resyncDegraded(clusterId);
          await this.checkNodes(clusterId);
          // A reload that was not seen in time marks a certificate "not deployed" on nodes that serve it. What the nodes
          // serve decides, so HTTPS is not left off by a stale mark.
          await this.certificates.recheckCluster(clusterId, lease);
          built = await this.buildPlan(clusterId);
          if (built.output.planId !== planId) throw new ConflictException(PLAN_OUT_OF_DATE);
          if (built.output.blockers.length > 0) {
            throw new ConflictException(`The apply is refused: ${built.output.blockers.join("; ")}`);
          }
          const [inserted] = await this.db.insert(lbApplies).values({ clusterId, status: "running", startedBy: actor.id, log: [] }).returning();
          row = inserted!;
        } catch (err) {
          reject(err);
          return;
        }
        resolve(toLbApply(row, actor.name));
        await runApply(
          { applyId: row.id, clusterId, plan: built.output, endpoints: built.endpoints, lease },
          this.ports(built),
        );
      }).catch((err: unknown) => reject(err));
    });
  }

  async listApplies(clusterId: string): Promise<LbApply[]> {
    await this.clusterRow(clusterId);
    const rows = await this.db
      .select({ apply: lbApplies, name: users.name })
      .from(lbApplies)
      .leftJoin(users, eq(users.id, lbApplies.startedBy))
      .where(eq(lbApplies.clusterId, clusterId))
      .orderBy(desc(lbApplies.startedAt))
      .limit(50);
    return rows.map((r) => toLbApply(r.apply, r.name ?? null));
  }

  async getApply(applyId: string): Promise<LbApply> {
    const [row] = await this.db
      .select({ apply: lbApplies, name: users.name })
      .from(lbApplies)
      .leftJoin(users, eq(users.id, lbApplies.startedBy))
      .where(eq(lbApplies.id, applyId))
      .limit(1);
    if (!row) throw new NotFoundException("No such apply");
    return toLbApply(row.apply, row.name ?? null);
  }

  /** The ports the background apply uses: the node clients, the re-plan of one node, and the store. */
  private ports(built: BuiltPlan): ApplyPorts {
    return {
      ops: async (nodeId) => new DataplaneNodeOps(await this.factory.forNode(nodeId)),
      verify: (nodeId, snapshot) => this.verify(built, nodeId, snapshot),
      store: this.store(),
    };
  }

  /** The changes still needed on one node after its apply (empty when it matches the plan). */
  /**
   * Re-plans one node with its new snapshot. The applied items are the ones this node's target records on success, so the
   * routes the apply just wrote count as managed (not as unmanaged routes that now overlap).
   */
  private verify(built: BuiltPlan, nodeId: string, snapshot: NodeSnapshot): string[] {
    const input = built.input;
    const node = input.nodes.find((n) => n.id === nodeId);
    if (!node) return [`node ${nodeId} is not in the plan`];
    const target = built.output.targets.find((t) => t.nodeId === nodeId);
    const applied = { ...(input.applied ?? {}), ...(target ? { [nodeId]: target.items } : {}) };
    const replanned = planCluster({
      ...input,
      applied,
      nodes: [{ ...node, reachable: true, error: null, checkFailure: null, degraded: "", configVersion: snapshot.version, snapshot }],
    });
    return (replanned.nodes[0]?.changes ?? []).map((c) => `${c.action} ${c.object}`);
  }

  private store(): ApplyStore {
    return {
      saveRevert: async (applyId, raws) => {
        await this.db.update(lbApplies).set({ revertEnc: encryptSecret(JSON.stringify(raws)) }).where(eq(lbApplies.id, applyId));
      },
      writeLog: async (applyId, log) => {
        await this.db.update(lbApplies).set({ log }).where(eq(lbApplies.id, applyId));
      },
      finish: async (applyId, status, error) => {
        await this.db.update(lbApplies).set({ status, error, finishedAt: new Date() }).where(eq(lbApplies.id, applyId));
      },
      markApplied: async (cluster, applied, endpoints) => {
        const state: AppliedState = { version: 1, nodes: applied };
        await this.db.update(lbClusters).set({ appliedState: state, appliedAt: new Date(), updatedAt: new Date() }).where(eq(lbClusters.id, cluster));
        for (const e of endpoints) {
          await this.db
            .update(lbEndpoints)
            .set({ state: e.state, lastError: e.lastError, updatedAt: new Date() })
            .where(eq(lbEndpoints.id, e.id));
        }
      },
    };
  }

  /** Degraded nodes are resynced from their own file before the plan is rebuilt; a failure refuses the apply. */
  private async resyncDegraded(clusterId: string): Promise<void> {
    const nodes = await this.db.select().from(lbNodes).where(eq(lbNodes.clusterId, clusterId));
    for (const node of nodes) {
      if (node.degraded === "") continue;
      try {
        const client = await this.factory.forNode(node.id);
        await client.resyncRaw();
      } catch (err) {
        throw new ConflictException(`${node.name} is degraded and could not be resynced: ${errorText(err)}`);
      }
    }
  }

  /** The checks run again before every apply (docs/load-balancers.md, 3.2). A check that cannot run is left to the blockers. */
  private async checkNodes(clusterId: string): Promise<void> {
    const nodes = await this.db.select({ id: lbNodes.id }).from(lbNodes).where(eq(lbNodes.clusterId, clusterId));
    for (const node of nodes) {
      try {
        await this.checks.checkNode(node.id);
      } catch {
        // The node's stored check stays as it was; the planner reports a failing one as a blocker.
      }
    }
  }

  private async nodeInput(node: NodeRow): Promise<PlanNodeInput> {
    const base = {
      id: node.id,
      name: node.name,
      degraded: node.degraded,
      checkFailure: node.lastCheck ? (node.lastCheck.results.find((r) => r.status === "fail")?.message ?? (node.lastCheck.status === "fail" ? "failed" : null)) : null,
    };
    try {
      const client = await this.factory.forNode(node.id);
      const snapshot = await readSnapshot(client);
      return { ...base, reachable: true, error: null, configVersion: snapshot.version, snapshot };
    } catch (err) {
      return { ...base, reachable: false, error: `The node could not be read: ${errorText(err)}`, configVersion: null, snapshot: null };
    }
  }

  private async clusterRow(clusterId: string): Promise<typeof lbClusters.$inferSelect> {
    const [row] = await this.db.select().from(lbClusters).where(eq(lbClusters.id, clusterId)).limit(1);
    if (!row) throw new NotFoundException("No such load balancer cluster");
    return row;
  }
}
