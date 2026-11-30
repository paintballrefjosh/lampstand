import type { DataplaneClient, DataplaneTransaction } from "../dataplane/dataplane-client";
import type { ApplyNodeOps } from "./routing-apply";
import { generateDefaultCertPem } from "./default-cert";
import { OUR_CERT, OUR_MAP, type NodeSnapshot, type NodeTarget } from "./routing-model";

/**
 * The Data Plane API side of routing: reads a node into a `NodeSnapshot`, and runs a `NodeTarget` against a node. Nothing
 * else here decides anything; the planner has already decided.
 */

/** Reads everything the planner compares. Read-only. */
export async function readSnapshot(client: DataplaneClient): Promise<NodeSnapshot> {
  const version = await client.configVersion();
  const frontends = [];
  for (const f of await client.frontends()) {
    frontends.push({
      name: f.name,
      binds: await client.binds(f.name),
      httpRules: await client.httpRequestRules(f.name),
      switchRules: await client.backendSwitchingRules(f.name),
      acls: (await client.frontendAcls(f.name)).map((acl) => ({ name: acl.acl_name, criteria: `${acl.criterion} ${acl.value}` })),
    });
  }
  const backends = [];
  for (const b of await client.backends()) {
    backends.push({ name: b.name, backend: b, servers: await client.servers(b.name) });
  }
  const maps = (await client.listStorageMaps()).map((m) => m.storage_name);
  const certs = (await client.listCertificates()).map((c) => c.storage_name);
  return { version, frontends, backends, maps, certs };
}

export function hasTransactionWork(t: NodeTarget): boolean {
  return t.frontends.length > 0 || t.backends.length > 0 || t.servers.length > 0 || t.httpRules.length > 0 || t.switchRules.length > 0;
}

/**
 * The operations of one target, in the order the API needs them inside one transaction: frontends and binds, backends and
 * servers, the rule lists, then the removals. The API validates the whole transaction at commit.
 */
export async function applyTargetOps(tx: DataplaneTransaction, t: NodeTarget): Promise<void> {
  for (const f of t.frontends) {
    await tx.createFrontend({ name: f.name });
    for (const bind of f.binds) await tx.createBind(f.name, bind);
  }
  for (const b of t.backends) {
    if (b.action === "create" && b.body) await tx.createBackend(b.body);
    if (b.action === "replace" && b.body) await tx.replaceBackend(b.name, b.body);
  }
  for (const s of t.servers) {
    if (s.action === "create" && s.body) await tx.createServer(s.backend, s.body);
    if (s.action === "replace" && s.body) await tx.replaceServer(s.backend, s.name, s.body);
  }
  for (const r of t.httpRules) await tx.replaceHttpRequestRules(r.frontend, r.rules);
  for (const r of t.switchRules) await tx.replaceBackendSwitchingRules(r.frontend, r.rules);
  for (const s of t.servers) {
    if (s.action === "delete") await tx.deleteServer(s.backend, s.name);
  }
  for (const b of t.backends) {
    if (b.action === "delete") await tx.deleteBackend(b.name);
  }
}

/** The ApplyNodeOps of one node, over its Data Plane client. */
export class DataplaneNodeOps implements ApplyNodeOps {
  constructor(private readonly client: DataplaneClient) {}

  rawConfig(): Promise<string> {
    return this.client.rawConfig();
  }

  async ensureStorage(target: NodeTarget): Promise<void> {
    if (target.mapMissing) await this.client.createStorageMap(OUR_MAP, "", "HTTP-01 challenge tokens");
    if (target.certMissing) await this.client.createCertificate(OUR_CERT, generateDefaultCertPem());
  }

  async transact(target: NodeTarget): Promise<void> {
    if (!hasTransactionWork(target)) return;
    await this.client.transaction((tx) => applyTargetOps(tx, target));
  }

  async restore(raw: string): Promise<void> {
    await this.client.restoreRaw(raw);
  }

  async health(): Promise<string> {
    return (await this.client.health()).haproxy;
  }

  snapshot(): Promise<NodeSnapshot> {
    return readSnapshot(this.client);
  }
}
