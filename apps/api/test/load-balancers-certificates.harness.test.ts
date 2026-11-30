import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "reflect-metadata";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { ConflictException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import * as schema from "../src/db/schema";
import { lbBackends, lbEndpoints, groups, groupMemberships, users } from "../src/db/schema";
import type { ClusterJobs } from "../src/cluster/cluster-jobs.service";
import type { NotificationsService } from "../src/notifications/notifications.service";
import { CloudflareClient, CloudflareClientFactory, type CloudflareZone } from "../src/load-balancers/dns-providers/cloudflare";
import type { AuthoritativeTxtResolver } from "../src/load-balancers/acme/types";
import { AcmeService, SettingsAcmeAccountKeys } from "../src/load-balancers/acme/acme.service";
import { LoadBalancerNodes } from "../src/load-balancers/core/load-balancer-nodes.service";
import { LoadBalancerSettings } from "../src/load-balancers/core/load-balancer-settings.service";
import { DataplaneFactory } from "../src/load-balancers/dataplane/dataplane.factory";
import { LB_ACME_MAP, LB_ACME_MAP_PATH, LB_CERT_DIR, LB_CHALLENGE_PREFIX, LB_HTTP_FRONTEND, LB_HTTPS_FRONTEND } from "../src/load-balancers/shared/node-layout";
import { CertificateDeployer } from "../src/load-balancers/certificates/certificate-deployer";
import { CERTIFICATE_NOTIFICATION_KIND, LoadBalancerCertificates } from "../src/load-balancers/certificates/certificates.service";
import { servedCertificate } from "../src/load-balancers/certificates/served-certificate";
import type { DataplaneClient } from "../src/load-balancers/dataplane/dataplane-client";

/**
 * Phase 3 certificates against the copy of the trial harness (tests/loadbalancers, project lbcert, subnet 10.211.80, port
 * offset 2000). Opt-in: LB_HARNESS=1, run by tests/loadbalancers/cert-run.sh inside the copy's network, where the names
 * pebble, challtestsrv (DNS on 8053), cloudflare and the two nodes resolve. Nothing outside the copy is contacted: the
 * Cloudflare client is pointed at the fake, the ACME directory at Pebble, and both nodes are the copy's own.
 *
 * It drives the real service (LoadBalancerCertificates) with the real issuer, deployer, publisher, lease and claims, and a
 * real CockroachDB scratch database (LB_CERT_DATABASE_URL). Only the cluster-job registry and the notifications are stubs.
 *
 * The routing layout the publisher expects (the map, the challenge rules, the HTTP and HTTPS frontends) is built here the
 * way the routing apply will build it (node-layout.ts); the trial's own `http-in` frontend is removed from the copy's nodes
 * because it binds port 80 too.
 */
const enabled = process.env.LB_HARNESS === "1";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; run tests/loadbalancers/cert-run.sh`);
  return v;
}

const TOKEN = "trial-cf-token-not-a-secret";
const NODE_PASS = "trial-api-pass-2026";
const STEP_MS = 240_000;

/** TXT values from the copy's challenge DNS (challtestsrv), asked directly: the test zone has no delegation. */
function dnsTxt(server: string): AuthoritativeTxtResolver {
  const resolver = new Resolver();
  resolver.setServers([server]);
  return {
    async txtValues(_zone: string, host: string): Promise<string[]> {
      try {
        return (await resolver.resolveTxt(host)).map((parts) => parts.join(""));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENODATA" || code === "ENOTFOUND") return [];
        throw err;
      }
    },
  };
}

const CHALLENGE_RULE = {
  type: "return",
  cond: "if",
  cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} } { path,field(4,/),map_str(${LB_ACME_MAP_PATH}),length gt 0 }`,
  return_status_code: 200,
  return_content_type: "text/plain",
  return_content_format: "lf-string",
  return_content: `%[path,field(4,/),map_str(${LB_ACME_MAP_PATH})]`,
};
const NOT_FOUND_RULE = { type: "return", cond: "if", cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} }`, return_status_code: 404, return_content_type: "text/plain", return_content_format: "string", return_content: "notfound" };
const REDIRECT_RULE = { type: "redirect", cond: "unless", cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} }`, redir_type: "scheme", redir_value: "https", redir_code: 301 };

/** The routing layout on one node: the map, the challenge rules, the HTTP and the HTTPS frontends (idempotent). */
async function layOut(client: DataplaneClient): Promise<void> {
  const maps = await client.listStorageMaps();
  if (!maps.some((m) => m.storage_name === LB_ACME_MAP)) await client.createStorageMap(LB_ACME_MAP, "", "HTTP-01 answers");
  const frontends = (await client.frontends()).map((f) => f.name);
  if (frontends.includes(LB_HTTP_FRONTEND) && frontends.includes(LB_HTTPS_FRONTEND)) return;
  await client.transaction(async (tx) => {
    if (frontends.includes("http-in")) await tx.deleteFrontend("http-in");
    if (!frontends.includes(LB_HTTP_FRONTEND)) {
      await tx.createFrontend({ name: LB_HTTP_FRONTEND, default_backend: "web_default" });
      await tx.createBind(LB_HTTP_FRONTEND, { name: "http", address: "*", port: 80 });
      await tx.replaceHttpRequestRules(LB_HTTP_FRONTEND, [CHALLENGE_RULE, NOT_FOUND_RULE, REDIRECT_RULE]);
    }
    if (!frontends.includes(LB_HTTPS_FRONTEND)) {
      await tx.createFrontend({ name: LB_HTTPS_FRONTEND, default_backend: "web_default" });
      await tx.createBind(LB_HTTPS_FRONTEND, { name: "https", address: "*", port: 443, ssl: true, ssl_certificate: LB_CERT_DIR });
    }
  });
}

describe.skipIf(!enabled)("certificates on the lbcert copy (LB_HARNESS=1)", () => {
  // Read in beforeAll: the environment is only there when the copy runs (cert-run.sh).
  let subnet = "10.211.80";
  let nodeIp = { lb1: "10.211.80.11", lb2: "10.211.80.12" };
  let zoneName = "";
  let runDir = "";
  let dnsServer = "";
  let cfUrl = "";

  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let nodes: LoadBalancerNodes;
  let factory: DataplaneFactory;
  let certs: LoadBalancerCertificates;
  let cf: CloudflareClient;
  let zone: CloudflareZone;
  let clusterId = "";
  let lb1Id = "";
  let lb2Id = "";
  let notified: { kind: string; title: string; recipientUserId: string }[] = [];
  let adminId = "";
  let adminGroupId = "";
  let dnsCertId = "";
  let httpCertId = "";

  const clientOf = (name: "lb1" | "lb2") => factory.forNode(name === "lb1" ? lb1Id : lb2Id);

  /**
   * Waits for the background issues of this process and for the cluster lease to be released: the row says "issued" while the
   * deploy and the alert check still run, so a test that goes on before that would race with them.
   */
  async function settle(): Promise<void> {
    await certs.idle();
    for (let i = 0; i < 300; i++) {
      const held = await pool.query("SELECT claimed_by FROM lb_clusters WHERE id = $1", [clusterId]);
      if (held.rows[0]?.claimed_by === null) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** The certificate row as the API shows it, polled until the predicate holds and the cluster is idle. */
  async function waitFor(id: string, ok: (c: Awaited<ReturnType<LoadBalancerCertificates["list"]>>[number]) => boolean, ms = STEP_MS) {
    const deadline = Date.now() + ms;
    for (;;) {
      const row = (await certs.list(clusterId)).find((c) => c.id === id)!;
      if (ok(row)) {
        await settle();
        return (await certs.list(clusterId)).find((c) => c.id === id)!;
      }
      if (row.status === "failed") throw new Error(`certificate failed: ${row.lastError}`);
      if (Date.now() > deadline) throw new Error(`certificate ${id} did not reach the wanted state: ${row.status} ${row.lastError ?? ""}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  async function served(name: "lb1" | "lb2", sni: string) {
    return servedCertificate(nodeIp[name], sni);
  }

  beforeAll(async () => {
    const dbUrl = need("LB_CERT_DATABASE_URL");
    const directory = need("LB_CERT_PEBBLE_DIRECTORY");
    cfUrl = need("LB_CERT_CF_URL");
    dnsServer = need("LB_CERT_DNS");
    zoneName = need("LB_CERT_ZONE");
    runDir = need("LB_CERT_RUN_DIR");
    subnet = process.env.LB_CERT_SUBNET ?? subnet;
    nodeIp = { lb1: `${subnet}.11`, lb2: `${subnet}.12` };
    process.env.AUTH_SECRET ??= "lbcert-harness-secret-0123456789abcdef";
    pool = new Pool({ connectionString: dbUrl, max: 6 });
    db = drizzle(pool, { schema });
    await pool.query("DELETE FROM lb_clusters");
    await pool.query("DELETE FROM settings WHERE key LIKE 'loadbalancers.%'");

    const bus = { publish: () => undefined, onEvent: () => undefined } as never;
    const { SettingsService } = await import("../src/settings/settings.service");
    const settings = new SettingsService(db as never, bus);
    const site = new LoadBalancerSettings(settings);
    nodes = new LoadBalancerNodes(db as never);
    factory = new DataplaneFactory(nodes);

    cf = new CloudflareClient(TOKEN, cfUrl);
    zone = await cf.zoneFor(zoneName);
    // The site's Cloudflare is the fake: the factory is pointed at it, never at the real API.
    class CopyCloudflare extends CloudflareClientFactory {
      override async client(): Promise<CloudflareClient> {
        return new CloudflareClient(TOKEN, cfUrl);
      }
    }
    const acme = new AcmeService(site, new SettingsAcmeAccountKeys(settings), new CopyCloudflare(settings), {
      txtResolver: dnsTxt(dnsServer),
      dnsWait: { timeoutMs: 60_000, intervalMs: 500 },
    });
    await site.write({ acmeEmail: "", acmeDirectory: "custom", acmeCustomUrl: directory, cloudflareToken: TOKEN }, null);

    const jobs = { register: () => undefined } as unknown as ClusterJobs;
    const notifications = {
      createMany: vi.fn(async (items: { kind: string; title: string; recipientUserId: string }[]) => {
        notified.push(...items.map((i) => ({ kind: i.kind, title: i.title, recipientUserId: i.recipientUserId })));
      }),
    } as unknown as NotificationsService;
    const deployer = new CertificateDeployer(factory);
    certs = new LoadBalancerCertificates(db as never, nodes, factory, acme, deployer, site, settings, jobs, notifications);

    // An administrator to receive the alerts: the scratch database has no seed, so the harness makes one (removed in afterAll).
    const [user] = await db.insert(users).values({ email: "lbcert-harness-admin@lbcert.test", name: "Harness admin" }).returning();
    adminId = user!.id;
    const [group] = await db.insert(groups).values({ name: "admin", description: "lbcert harness" }).returning();
    adminGroupId = group!.id;
    await db.insert(groupMemberships).values({ groupId: adminGroupId, userId: adminId });

    const cluster = await nodes.createCluster({ name: "lbcert harness", virtualIp: `${subnet}.100`, publicAddress: "", notes: "" });
    clusterId = cluster.id;
    const pin = (name: "lb1" | "lb2") => new X509Certificate(readFileSync(`${runDir}/certs/${name}.pem`)).fingerprint256.toUpperCase();
    lb1Id = (await nodes.createNode(clusterId, { name: "lb1", apiUrl: `https://${nodeIp.lb1}:5555`, username: "admin", password: NODE_PASS, tlsFingerprint: pin("lb1"), position: 0 })).id;
    lb2Id = (await nodes.createNode(clusterId, { name: "lb2", apiUrl: `https://${nodeIp.lb2}:5555`, username: "admin", password: NODE_PASS, tlsFingerprint: pin("lb2"), position: 1 })).id;
    // Files left by an earlier run would shadow the new ones (HAProxy serves the first matching file of the folder).
    for (const n of ["lb1", "lb2"] as const) {
      const client = await clientOf(n);
      for (const f of await client.listCertificates()) {
        if (f.storage_name.startsWith("lampstand-")) await client.deleteCertificate(f.storage_name);
      }
      await layOut(client);
    }
  }, 300_000);

  afterAll(async () => {
    if (clusterId) {
      await pool.query("DELETE FROM lb_clusters WHERE id = $1", [clusterId]);
    }
    if (adminId) await pool.query("DELETE FROM users WHERE id = $1", [adminId]);
    if (adminGroupId) await pool.query("DELETE FROM groups WHERE id = $1", [adminGroupId]);
    await pool.end();
  });

  it("issues a wildcard by DNS-01, deploys it to both nodes, and leaves no TXT record", async () => {
    const created = await certs.create(clusterId, { names: [`*.${zoneName}`, zoneName], method: "dns-01" });
    dnsCertId = created.id;
    const row = await waitFor(dnsCertId, (c) => c.status === "issued" && c.nodes.length === 2);
    expect(row.nodes.map((n) => [n.nodeId, n.deployed, n.serving])).toEqual([
      [lb1Id, true, true],
      [lb2Id, true, true],
    ]);
    expect(row.nodes.every((n) => n.storageName)).toBe(true);
    expect(await cf.listRecords(zone.id, { name: `_acme-challenge.${zoneName}`, type: "TXT" })).toEqual([]);
    expect(new Date(row.notAfter!).getTime()).toBeGreaterThan(Date.now());
    // The API never returns the key or the certificate text.
    expect(JSON.stringify(row)).not.toMatch(/PRIVATE KEY|BEGIN CERTIFICATE/);
  }, STEP_MS + 30_000);

  it("issues a name by HTTP-01 through the nodes' own answers, and removes the tokens", async () => {
    const name = `web.${zoneName}`;
    const a = await cf.createRecord(zone.id, { type: "A", name, content: nodeIp.lb1, ttl: 60, comment: "lbcert harness" });
    try {
      const created = await certs.create(clusterId, { names: [name], method: "http-01" });
      httpCertId = created.id;
      const row = await waitFor(httpCertId, (c) => c.status === "issued" && c.nodes.length === 2);
      expect(row.nodes.every((n) => n.deployed && n.serving === true)).toBe(true);
      for (const n of ["lb1", "lb2"] as const) {
        expect(await (await clientOf(n)).listRuntimeMapEntries(LB_ACME_MAP)).toEqual([]);
      }
    } finally {
      await cf.deleteRecord(zone.id, a.id);
    }
  }, STEP_MS + 30_000);

  it("refuses a second certificate for the same names", async () => {
    await expect(certs.create(clusterId, { names: [`*.${zoneName}`, zoneName], method: "dns-01" })).rejects.toBeInstanceOf(ConflictException);
  });

  it("renews the live certificate: the nodes serve the new one under the same file name", async () => {
    const before = (await certs.list(clusterId)).find((c) => c.id === dnsCertId)!;
    const oldSerial = (await served("lb1", zoneName)).serialNumber;
    await certs.renew(dnsCertId);
    const row = await waitFor(dnsCertId, (c) => c.status === "issued" && c.updatedAt !== before.updatedAt);
    // A renewal that failed keeps the old certificate and says why: report that rather than a serial mismatch.
    expect({ lastError: row.lastError, notAfter: row.notAfter }).toEqual({ lastError: null, notAfter: expect.any(String) });
    // The authority's lifetime varies (Pebble issued both 7 and 90 days in the trial), so only the change is asserted.
    expect(row.notAfter).not.toBe(before.notAfter);
    expect(row.nodes.map((n) => n.storageName)).toEqual(before.nodes.map((n) => n.storageName));
    const nowSerial = (await served("lb1", zoneName)).serialNumber;
    expect(nowSerial).not.toBe(oldSerial);
    expect(row.nodes.every((n) => n.serving === true)).toBe(true);
  }, STEP_MS + 30_000);

  it("the daily check finds a node that lost its file and deploys it again", async () => {
    const row = (await certs.list(clusterId)).find((c) => c.id === dnsCertId)!;
    const lost = row.nodes.find((n) => n.nodeId === lb2Id)!;
    await (await clientOf("lb2")).deleteCertificate(lost.storageName!);
    await certs.checkAll();
    const after = (await certs.list(clusterId)).find((c) => c.id === dnsCertId)!;
    expect(after.nodes.find((n) => n.nodeId === lb2Id)).toMatchObject({ deployed: true, serving: true });
    expect((await served("lb2", zoneName)).serialNumber).toBe((await served("lb1", zoneName)).serialNumber);
  }, STEP_MS);

  it("refuses to delete a certificate an endpoint uses, then deletes it from both nodes", async () => {
    const [backend] = await db
      .insert(lbBackends)
      .values({ clusterId, name: "web", balance: "roundrobin", healthCheck: { type: "tcp", path: "/", expectStatus: null, intervalSec: 5 }, tls: { enabled: false, verify: true }, servers: [{ name: "web1", address: `${subnet}.31`, port: 80, weight: 100, backup: false }] })
      .returning();
    const [endpoint] = await db.insert(lbEndpoints).values({ clusterId, domain: `app.${zoneName}`, backendId: backend!.id, https: true, certificateId: dnsCertId }).returning();
    try {
      await expect(certs.delete(dnsCertId)).rejects.toBeInstanceOf(ConflictException);
    } finally {
      await db.delete(lbEndpoints).where(eq(lbEndpoints.id, endpoint!.id));
    }

    const row = (await certs.list(clusterId)).find((c) => c.id === httpCertId)!;
    await certs.delete(httpCertId);
    expect((await certs.list(clusterId)).some((c) => c.id === httpCertId)).toBe(false);
    for (const n of ["lb1", "lb2"] as const) {
      const storedNames = (await (await clientOf(n)).listCertificates()).map((f) => f.storage_name);
      const nodeName = row.nodes.find((x) => x.nodeId === (n === "lb1" ? lb1Id : lb2Id))!.storageName!;
      expect(storedNames).not.toContain(nodeName);
    }
    expect(await pool.query("SELECT id FROM lb_certificates WHERE id = $1", [httpCertId])).toMatchObject({ rowCount: 0 });
  }, STEP_MS);

  it("recovers a row left in issuing after a restart, and reports an expiry once", async () => {
    // Pebble sometimes issues a short certificate, which is itself reported when it is renewed. This test starts from a
    // healthy row (no report pending, expiry far off) so that only the expiry it sets off can be reported here.
    await pool.query(`UPDATE lb_certificates SET alerted_problem = '', not_after = now() + interval '60 days' WHERE id = $1`, [dnsCertId]);
    await pool.query(`UPDATE lb_certificates SET status = 'issuing', claimed_until = now() - interval '1 hour' WHERE id = $1`, [dnsCertId]);
    await certs.runDue();
    const recovered = (await certs.list(clusterId)).find((c) => c.id === dnsCertId)!;
    expect(recovered.status).toBe("issued");

    await pool.query(`UPDATE lb_certificates SET not_after = now() + interval '5 days' WHERE id = $1`, [dnsCertId]);
    notified = [];
    await certs.alert(dnsCertId);
    await certs.alert(dnsCertId);
    const sent = notified.filter((n) => n.kind === CERTIFICATE_NOTIFICATION_KIND);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.recipientUserId).toBe(adminId);
    expect(sent[0]!.title).toMatch(/expires soon/);
    const flag = await pool.query("SELECT alerted_problem FROM lb_certificates WHERE id = $1", [dnsCertId]);
    expect(flag.rows[0]!.alerted_problem).toBe("expiring");
  }, STEP_MS);
});
