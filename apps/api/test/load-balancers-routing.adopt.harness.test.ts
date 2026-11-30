import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore } from "../src/load-balancers/dataplane/dataplane-client";
import type { NodeConnection } from "../src/load-balancers/net/pinned";
import { DataplaneNodeOps, readSnapshot } from "../src/load-balancers/routing/routing-node-ops";
import { runApply, type ApplyStore, type EndpointState } from "../src/load-balancers/routing/routing-apply";
import { planCluster } from "../src/load-balancers/routing/routing-planner";
import { desiredRoutes } from "../src/load-balancers/routing/routing-desired";
import type { DesiredBackend, PlanInput, PlanNodeInput, PlanOutput, NodeSnapshot } from "../src/load-balancers/routing/routing-model";
import type { LbApply } from "@lampstand/shared";

/**
 * Adoption against the trial nodes (docs/load-balancers.md, phase 5 meets phase 2). Opt-in: LB_HARNESS=1, a running copy of
 * the harness whose nodes are in their shipped starting configuration (recreate them, then pin the certificates). The rows
 * describe what the nodes already run: the backends web_app1 and web_app2 and the hand-written `use_backend ... if host_app1`
 * rules with their ACLs. The first apply must keep both hosts on the same backends, replace the hand-written rules with the
 * canonical ones, leave the ACL lines in place, and the second plan must be empty.
 *
 * Settings as in load-balancers-routing.harness.test.ts (LB_HARNESS_SUBNET, LB_HARNESS_RUN_DIR, LB_HARNESS_HTTP_LB1/2,
 * LB_HARNESS_PASSWORD).
 */

const enabled = process.env.LB_HARNESS === "1";
const SUBNET = process.env.LB_HARNESS_SUBNET ?? "10.211.77";
const RUN_DIR = process.env.LB_HARNESS_RUN_DIR ?? resolve(__dirname, "../../../tests/loadbalancers/run");
const PASSWORD = process.env.LB_HARNESS_PASSWORD ?? "trial-api-pass-2026";
const HTTP_PORT: Record<string, number> = { lb1: Number(process.env.LB_HARNESS_HTTP_LB1 ?? 18081), lb2: Number(process.env.LB_HARNESS_HTTP_LB2 ?? 18082) };
const NODES = ["lb1", "lb2"] as const;
const STEP_MS = 180_000;

function clientFor(name: string): DataplaneClient {
  const pem = readFileSync(join(RUN_DIR, "certs", `${name}.pem`), "utf8");
  const connection: NodeConnection = {
    nodeId: name,
    apiUrl: `https://${SUBNET}.${name === "lb1" ? 11 : 12}:5555`,
    username: "admin",
    password: PASSWORD,
    tlsFingerprint: new X509Certificate(pem).fingerprint256,
  };
  let reason = "";
  const store: NodeStateStore = {
    degradedReason: async () => reason,
    setDegraded: async (r: string) => {
      reason = r;
    },
  };
  return new DataplaneClient(connection, store);
}

function get(node: string, host: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: HTTP_PORT[node], path, method: "GET", headers: { host } }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString("utf8")));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", fail);
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

/** The row for an existing backend: the server addresses and weights are the ones the node runs. */
const webApp1: DesiredBackend = {
  name: "web_app1",
  balance: "roundrobin",
  healthCheck: { type: "tcp", path: "/", expectStatus: null, intervalSec: 5 },
  tls: { enabled: false, verify: true },
  servers: [{ name: "web1", address: "web1", port: 8080, weight: 1, backup: false }],
};
const webApp2: DesiredBackend = { ...webApp1, name: "web_app2", servers: [{ name: "web2", address: "web2", port: 8080, weight: 1, backup: false }] };

function hostRouteText(snap: NodeSnapshot): string[] {
  return (snap.frontends.find((f) => f.name === "http-in")?.switchRules ?? []).map((r) => `${String(r.cond_test)}=${r.name}`);
}

describe.skipIf(!enabled)("adoption of the hand-written rules and backends", () => {
  let applied: Record<string, Record<string, string>> | null = null;

  async function plan(): Promise<{ output: PlanOutput; input: PlanInput; endpoints: EndpointState[] }> {
    const endpoints = [
      { id: "e-app1", domain: "app1.lbtrial.test", pathPrefix: "", backendName: "web_app1", https: false, redirectHttp: false, certificateId: null },
      { id: "e-app2", domain: "app2.lbtrial.test", pathPrefix: "", backendName: "web_app2", https: false, redirectHttp: false, certificateId: null },
    ];
    const routes = desiredRoutes(endpoints, []);
    const nodes: PlanNodeInput[] = [];
    for (const id of NODES) {
      const snapshot = await readSnapshot(clientFor(id));
      nodes.push({ id, name: id, reachable: true, error: null, checkFailure: null, degraded: "", configVersion: snapshot.version, snapshot });
    }
    const input: PlanInput = { backends: [webApp1, webApp2], routes, applied, nodes };
    return { output: planCluster(input), input, endpoints: routes.map((r) => ({ id: r.endpointId, state: "live", lastError: r.note })) };
  }

  async function apply(p: { output: PlanOutput; input: PlanInput; endpoints: EndpointState[] }): Promise<LbApply["status"]> {
    let items: Record<string, Record<string, string>> | null = null;
    let error: string | null = null;
    const store: ApplyStore = {
      saveRevert: async () => undefined,
      writeLog: async () => undefined,
      finish: async (_id, _status, e) => {
        error = e;
      },
      markApplied: async (_c, i) => {
        items = i;
      },
    };
    const status = await runApply(
      { applyId: "adopt", clusterId: "adopt", plan: p.output, endpoints: p.endpoints, lease: { held: () => true } },
      {
        ops: async (id) => new DataplaneNodeOps(clientFor(id)),
        verify: (nodeId, snapshot) => {
          const target = p.output.targets.find((t) => t.nodeId === nodeId);
          const applied2 = { ...(p.input.applied ?? {}), ...(target ? { [nodeId]: target.items } : {}) };
          const node = p.input.nodes.find((n) => n.id === nodeId)!;
          const re = planCluster({ ...p.input, applied: applied2, nodes: [{ ...node, snapshot, configVersion: snapshot.version, degraded: "", checkFailure: null }] });
          return (re.nodes[0]?.changes ?? []).map((c) => `${c.action} ${c.object}`);
        },
        store,
      },
    );
    if (status === "succeeded") applied = items;
    else console.log(`apply ${status}: ${error ?? ""}`);
    return status;
  }

  it("the nodes start with the hand-written rules and their ACLs", async () => {
    const snap = await readSnapshot(clientFor("lb1"));
    expect(hostRouteText(snap)).toEqual(["host_app1=web_app1", "host_app2=web_app2"]);
    expect(snap.frontends[0]!.acls?.map((a) => a.name)).toEqual(["host_app1", "host_app2"]);
    expect((await get("lb1", "app1.lbtrial.test", "/")).body).toContain("web1");
  }, STEP_MS);

  it("the plan adopts the rows: the rules change, the backends do not", async () => {
    const p = await plan();
    expect(p.output.blockers).toEqual([]);
    for (const node of p.output.nodes) {
      const objects = node.changes.map((c) => c.object);
      expect(objects).toContain("route app1.lbtrial.test on http-in");
      expect(objects).toContain("route app2.lbtrial.test on http-in");
      expect(objects.filter((o) => o.includes("backend") || o.includes("server"))).toEqual([]);
    }
  }, STEP_MS);

  it("the apply keeps both hosts on their backends and leaves the ACL lines in place", async () => {
    const p = await plan();
    expect(await apply(p)).toBe("succeeded");
    for (const node of NODES) {
      expect((await get(node, "app1.lbtrial.test", "/")).body).toContain("web1");
      expect((await get(node, "app2.lbtrial.test", "/")).body).toContain("web2");
    }
    const snap = await readSnapshot(clientFor("lb2"));
    expect(hostRouteText(snap)).toEqual([
      "{ hdr(host),field(1,:),lower -m str app1.lbtrial.test }=web_app1",
      "{ hdr(host),field(1,:),lower -m str app2.lbtrial.test }=web_app2",
    ]);
    expect(snap.frontends[0]!.acls?.map((a) => a.name)).toEqual(["host_app1", "host_app2"]);
  }, STEP_MS);

  it("a second plan is empty: no changes and no drift", async () => {
    const p = await plan();
    expect(p.output.blockers).toEqual([]);
    expect(p.output.nodes.map((n) => ({ name: n.name, changes: n.changes.map((c) => c.object), drift: n.drift.map((d) => d.object) }))).toEqual([
      { name: "lb1", changes: [], drift: [] },
      { name: "lb2", changes: [], drift: [] },
    ]);
  }, STEP_MS);
});
