import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore } from "../src/load-balancers/dataplane/dataplane-client";
import type { NodeConnection } from "../src/load-balancers/net/pinned";
import { DataplaneNodeOps, readSnapshot } from "../src/load-balancers/routing/routing-node-ops";
import { runApply, type ApplyNodeOps, type ApplyStore, type EndpointState } from "../src/load-balancers/routing/routing-apply";
import { planCluster } from "../src/load-balancers/routing/routing-planner";
import { desiredRoutes, type EndpointRow } from "../src/load-balancers/routing/routing-desired";
import type { DesiredBackend, NodeSnapshot, NodeTarget, PlanInput, PlanNodeInput, PlanOutput } from "../src/load-balancers/routing/routing-model";
import type { LbApply } from "@lampstand/shared";

/**
 * Routing against the trial nodes (tests/loadbalancers, docs/load-balancers.md phase 2). Opt-in: runs only with LB_HARNESS=1,
 * against a running copy of the harness. It drives the real planner, the real Data Plane client, the real node operations and
 * the real apply run; the store is in memory (the database paths are covered by the service's own tests, not here).
 *
 * Settings (the copy's values; the trial's defaults when unset):
 *   LB_HARNESS_SUBNET       first three octets of the copy (default 10.211.77)
 *   LB_HARNESS_RUN_DIR      the copy's run folder with certs/lb1.pem and certs/lb2.pem
 *   LB_HARNESS_HTTP_LB1     host port of lb1's HTTP (default 18081); LB_HARNESS_HTTP_LB2 for lb2 (default 18082)
 *   LB_HARNESS_PASSWORD     the Data Plane API password (default: the trial's own value)
 *
 * The nodes are reached on their container addresses; the outbound guard refuses 127.0.0.1, so the Data Plane API is never
 * reached through the host ports. HTTP checks use the host ports with a Host header. Only the two trial nodes are changed.
 */

const enabled = process.env.LB_HARNESS === "1";
const SUBNET = process.env.LB_HARNESS_SUBNET ?? "10.211.77";
const RUN_DIR = process.env.LB_HARNESS_RUN_DIR ?? resolve(__dirname, "../../../tests/loadbalancers/run");
const PASSWORD = process.env.LB_HARNESS_PASSWORD ?? "trial-api-pass-2026";
const HTTP_PORT: Record<string, number> = {
  lb1: Number(process.env.LB_HARNESS_HTTP_LB1 ?? 18081),
  lb2: Number(process.env.LB_HARNESS_HTTP_LB2 ?? 18082),
};
const NODES = ["lb1", "lb2"] as const;
const STEP_MS = 180_000;

function connection(name: string): NodeConnection {
  const pem = readFileSync(join(RUN_DIR, "certs", `${name}.pem`), "utf8");
  return {
    nodeId: name,
    apiUrl: `https://${SUBNET}.${name === "lb1" ? 11 : 12}:5555`,
    username: "admin",
    password: PASSWORD,
    tlsFingerprint: new X509Certificate(pem).fingerprint256,
  };
}

function memoryStore(): NodeStateStore {
  let reason = "";
  return {
    degradedReason: async () => reason,
    setDegraded: async (r: string) => {
      reason = r;
    },
  };
}

function clientFor(name: string): DataplaneClient {
  return new DataplaneClient(connection(name), memoryStore());
}

/** One HTTP request to a node's host port with the given Host header; the body as text. */
function get(node: string, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolveRequest, reject) => {
    const req = request({ host: "127.0.0.1", port: HTTP_PORT[node], path, method: "GET", headers: { host } }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      res.on("end", () => resolveRequest({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

const app: DesiredBackend = {
  name: "lbroute_app",
  balance: "roundrobin",
  healthCheck: { type: "http", path: "/", expectStatus: null, intervalSec: 5 },
  tls: { enabled: false, verify: true },
  servers: [{ name: "web1", address: `${SUBNET}.31`, port: 8080, weight: 100, backup: false }],
};
const api: DesiredBackend = { ...app, name: "lbroute_api", servers: [{ name: "web2", address: `${SUBNET}.32`, port: 8080, weight: 100, backup: false }] };
const wild: DesiredBackend = { ...app, name: "lbroute_wild", servers: [{ name: "web2", address: `${SUBNET}.32`, port: 8080, weight: 100, backup: false }] };

interface Endpoint extends EndpointRow {
  backendName: string;
}

function endpoint(id: string, domain: string, pathPrefix: string, backendName: string): Endpoint {
  return { id, domain, pathPrefix, backendName, https: false, redirectHttp: false, certificateId: null };
}

/** The canonical text of the unmanaged HTTP frontend's switching rules and request rules (must not change). */
function unmanagedText(snap: NodeSnapshot): string {
  const f = snap.frontends.find((x) => x.name === "http-in");
  const names = (f?.switchRules ?? []).filter((r) => String(r.cond_test).startsWith("host_")).map((r) => `${r.cond_test}=${r.name}`);
  const rules = (f?.httpRules ?? []).filter((r) => r.type === "redirect" && String(r.cond_test) === "{ path_beg /legacy }").length;
  return `${names.join("|")} legacy=${rules}`;
}

describe.skipIf(!enabled)("routing against the trial nodes", () => {
  let applied: Record<string, Record<string, string>> | null = null;
  let lastInput: PlanInput | null = null;
  let baselineUnmanaged = "";

  async function nodeInputs(): Promise<PlanNodeInput[]> {
    const out: PlanNodeInput[] = [];
    for (const id of NODES) {
      const snapshot = await readSnapshot(clientFor(id));
      out.push({ id, name: id, reachable: true, error: null, checkFailure: null, degraded: "", configVersion: snapshot.version, snapshot });
    }
    return out;
  }

  async function plan(endpoints: Endpoint[], backends: DesiredBackend[]): Promise<{ output: PlanOutput; input: PlanInput; endpoints: EndpointState[] }> {
    const routes = desiredRoutes(endpoints, []);
    const input: PlanInput = { backends, routes, applied, nodes: await nodeInputs() };
    lastInput = input;
    return { output: planCluster(input), input, endpoints: routes.map((r) => ({ id: r.endpointId, state: "live", lastError: r.note })) };
  }

  /** Runs the real apply. `breakNode` makes that node's transaction fail with a refused operation (a real API error). */
  async function apply(p: { output: PlanOutput; input: PlanInput; endpoints: EndpointState[] }, breakNode?: string): Promise<LbApply["status"]> {
    const saved: { revert?: Record<string, string>; finish?: { status: LbApply["status"]; error: string | null }; applied?: Record<string, Record<string, string>> } = {};
    const store: ApplyStore = {
      saveRevert: async (_id, raws) => {
        saved.revert = raws;
      },
      writeLog: async (_id, log) => {
        if (process.env.LB_HARNESS_LOG === "1") console.log(JSON.stringify(log));
      },
      finish: async (_id, status, error) => {
        saved.finish = { status, error };
      },
      markApplied: async (_c, items) => {
        saved.applied = items;
      },
    };
    const ops = (nodeId: string): ApplyNodeOps => {
      const real = new DataplaneNodeOps(clientFor(nodeId));
      if (nodeId !== breakNode) return real;
      return {
        rawConfig: () => real.rawConfig(),
        ensureStorage: (t) => real.ensureStorage(t),
        transact: (t: NodeTarget) =>
          real.transact({
            ...t,
            switchRules: [...t.switchRules, { frontend: "no_such_frontend", rules: [{ cond: "if", cond_test: "{ always_true }", name: "web_default" }] }],
          }),
        restore: (raw) => real.restore(raw),
        health: () => real.health(),
        snapshot: () => real.snapshot(),
      };
    };
    const status = await runApply(
      { applyId: "harness", clusterId: "harness", plan: p.output, endpoints: p.endpoints, lease: { held: () => true } },
      {
        ops: async (id) => ops(id),
        verify: (nodeId, snapshot) => {
          const input = lastInput!;
          const node = input.nodes.find((n) => n.id === nodeId)!;
          const target = p.output.targets.find((t) => t.nodeId === nodeId);
          const applied = { ...(input.applied ?? {}), ...(target ? { [nodeId]: target.items } : {}) };
          const re = planCluster({ ...input, applied, nodes: [{ ...node, snapshot, configVersion: snapshot.version, degraded: "", checkFailure: null }] });
          return (re.nodes[0]?.changes ?? []).map((c) => `${c.action} ${c.object}`);
        },
        store,
      },
    );
    if (saved.applied) applied = saved.applied;
    if (status !== "succeeded") console.log(`apply ${status}: ${saved.finish?.error ?? ""}`);
    return status;
  }

  it("records the unmanaged starting configuration", async () => {
    const snaps = await Promise.all(NODES.map((n) => readSnapshot(clientFor(n))));
    baselineUnmanaged = unmanagedText(snaps[0]!);
    expect(baselineUnmanaged).toContain("host_app1=web_app1");
    expect((await get("lb1", "app1.lbtrial.test", "/")).body).toContain("web1");
    expect((await get("lb2", "app2.lbtrial.test", "/")).body).toContain("web2");
  }, STEP_MS);

  it("first apply on the brownfield keeps unmanaged routes working and routes the new endpoints", async () => {
    const endpoints = [endpoint("e-app", "lbroute.lbtrial.test", "", "lbroute_app"), endpoint("e-api", "lbroute.lbtrial.test", "/api", "lbroute_api"), endpoint("e-wild", "*.wild.lbtrial.test", "", "lbroute_wild")];
    const p = await plan(endpoints, [app, api, wild]);
    expect(p.output.blockers).toEqual([]);
    expect(await apply(p)).toBe("succeeded");

    for (const node of NODES) {
      expect((await get(node, "lbroute.lbtrial.test", "/")).body).toContain("web1");
      expect((await get(node, "lbroute.lbtrial.test", "/api/x")).body).toContain("web2");
      expect((await get(node, "deep.wild.lbtrial.test", "/")).body).toContain("web2");
      expect((await get(node, "app1.lbtrial.test", "/")).body).toContain("web1");
      expect((await get(node, "app2.lbtrial.test", "/")).body).toContain("web2");
      expect((await get(node, "unknown.example.org", "/")).status).toBe(200);
    }
    const snaps = await Promise.all(NODES.map((n) => readSnapshot(clientFor(n))));
    expect(unmanagedText(snaps[0]!)).toBe(baselineUnmanaged);
    expect(unmanagedText(snaps[1]!)).toBe(baselineUnmanaged);
  }, STEP_MS);

  it("a second plan after the apply is empty: no changes, no drift", async () => {
    const p = await plan([endpoint("e-app", "lbroute.lbtrial.test", "", "lbroute_app"), endpoint("e-api", "lbroute.lbtrial.test", "/api", "lbroute_api"), endpoint("e-wild", "*.wild.lbtrial.test", "", "lbroute_wild")], [app, api, wild]);
    const summary = p.output.nodes.map((n) => ({ name: n.name, changes: n.changes.map((c) => `${c.action} ${c.object}`), drift: n.drift.map((d) => d.object) }));
    expect(summary).toEqual([
      { name: "lb1", changes: [], drift: [] },
      { name: "lb2", changes: [], drift: [] },
    ]);
    expect(p.output.blockers).toEqual([]);
  }, STEP_MS);

  it("deleting one endpoint and its backend removes only the managed objects", async () => {
    const p = await plan([endpoint("e-app", "lbroute.lbtrial.test", "", "lbroute_app"), endpoint("e-wild", "*.wild.lbtrial.test", "", "lbroute_wild")], [app, wild]);
    expect(p.output.blockers).toEqual([]);
    expect(await apply(p)).toBe("succeeded");
    for (const node of NODES) {
      expect((await get(node, "lbroute.lbtrial.test", "/api/x")).body).toContain("web1");
      expect((await get(node, "deep.wild.lbtrial.test", "/")).body).toContain("web2");
      expect((await get(node, "app1.lbtrial.test", "/")).body).toContain("web1");
    }
    const snap = await readSnapshot(clientFor("lb1"));
    expect(snap.backends.map((b) => b.name).sort()).toEqual(["lbroute_app", "lbroute_wild", "web_app1", "web_app2", "web_default"]);
    expect(unmanagedText(snap)).toBe(baselineUnmanaged);
  }, STEP_MS);

  it("a failure on node 2 puts both nodes back and records nothing new", async () => {
    const before = await Promise.all(NODES.map((n) => readSnapshot(clientFor(n))));
    const appliedBefore = JSON.stringify(applied);
    const p = await plan([endpoint("e-app", "lbroute.lbtrial.test", "", "lbroute_app"), endpoint("e-new", "new.lbtrial.test", "", "lbroute_app"), endpoint("e-wild", "*.wild.lbtrial.test", "", "lbroute_wild")], [app, wild]);
    expect(p.output.blockers).toEqual([]);
    expect(await apply(p, "lb2")).toBe("reverted");
    expect(JSON.stringify(applied)).toBe(appliedBefore);
    const after = await Promise.all(NODES.map((n) => readSnapshot(clientFor(n))));
    for (let i = 0; i < NODES.length; i++) {
      const names = after[i]!.frontends.find((f) => f.name === "http-in")!.switchRules.map((r) => String(r.cond_test));
      expect(names.some((t) => t.includes("new.lbtrial.test"))).toBe(false);
      expect(before[i]!.backends.map((b) => b.name).sort()).toEqual(after[i]!.backends.map((b) => b.name).sort());
      expect((await get(NODES[i]!, "new.lbtrial.test", "/")).body).toContain("web");
    }
    expect(unmanagedText(after[0]!)).toBe(baselineUnmanaged);
    expect(unmanagedText(after[1]!)).toBe(baselineUnmanaged);
  }, STEP_MS);

  it("removing everything managed leaves the unmanaged routes exactly as they were", async () => {
    const p = await plan([], []);
    expect(await apply(p)).toBe("succeeded");
    for (const node of NODES) {
      expect((await get(node, "app1.lbtrial.test", "/")).body).toContain("web1");
      expect((await get(node, "app2.lbtrial.test", "/")).body).toContain("web2");
    }
    const snap = await readSnapshot(clientFor("lb2"));
    expect(unmanagedText(snap)).toBe(baselineUnmanaged);
    const again = await plan([], []);
    expect(again.output.nodes.every((n) => n.changes.length === 0 && n.drift.length === 0)).toBe(true);
  }, STEP_MS);
});

/** Used by the test to read a node's frontends without the planner; kept for the failure assertions. */
export type { PlanOutput };
