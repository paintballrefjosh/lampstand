import { describe, expect, it } from "vitest";
import { runApply, type ApplyNodeOps, type ApplyStore, type EndpointState } from "../src/load-balancers/routing/routing-apply";
import { planCluster } from "../src/load-balancers/routing/routing-planner";
import type { DesiredRoute, NodeSnapshot, NodeTarget, PlanInput, PlanNodeInput } from "../src/load-balancers/routing/routing-model";
import type { LbApply } from "@lampstand/shared";

/** The apply orchestration with fakes: a second node failing must put both nodes back, and every other stop must say why. */

function snapshot(): NodeSnapshot {
  return {
    version: 3,
    frontends: [{ name: "http-in", binds: [{ name: "http", address: "*", port: 80, ssl: false }], httpRules: [], switchRules: [] }],
    backends: [{ name: "web_default", backend: { name: "web_default", balance: { algorithm: "roundrobin" } }, servers: [] }],
    maps: [],
    certs: [],
  };
}

const route: DesiredRoute = { endpointId: "e1", domain: "app.example.org", pathPrefix: "", backend: "app", https: false, redirect: false, note: null };
const app = {
  name: "app",
  balance: "roundrobin",
  healthCheck: { type: "tcp" as const, path: "/", expectStatus: null, intervalSec: 5 },
  tls: { enabled: false, verify: true },
  servers: [{ name: "app1", address: "10.0.0.41", port: 8080, weight: 100, backup: false }],
};

function nodeInput(id: string): PlanNodeInput {
  return { id, name: id, reachable: true, error: null, checkFailure: null, degraded: "", configVersion: 3, snapshot: snapshot() };
}

function planFor(nodes: string[]) {
  const input: PlanInput = { backends: [app], routes: [route], applied: null, nodes: nodes.map(nodeInput) };
  return planCluster(input);
}

interface FakeNode {
  ops: ApplyNodeOps;
  calls: string[];
}

function fakeNode(name: string, opts: { failTransact?: boolean; failRestore?: boolean; health?: string } = {}): FakeNode {
  const calls: string[] = [];
  const ops: ApplyNodeOps = {
    rawConfig: async () => `raw-of-${name}`,
    ensureStorage: async () => {
      calls.push("storage");
    },
    transact: async (t: NodeTarget) => {
      calls.push(`transact ${t.backends.length}`);
      if (opts.failTransact) throw new Error("validation error: unable to find required use_backend");
    },
    restore: async (raw: string) => {
      calls.push(`restore ${raw}`);
      if (opts.failRestore) throw new Error("reload failed");
    },
    health: async () => opts.health ?? "up",
    snapshot: async () => snapshot(),
  };
  return { ops, calls };
}

function fakeStore() {
  const seen = {
    revert: null as Record<string, string> | null,
    log: [] as LbApply["log"][],
    finish: null as { status: LbApply["status"]; error: string | null } | null,
    applied: null as Record<string, Record<string, string>> | null,
    endpoints: null as EndpointState[] | null,
  };
  const store: ApplyStore = {
    saveRevert: async (_id, raws) => {
      seen.revert = raws;
    },
    writeLog: async (_id, log) => {
      seen.log.push(log);
    },
    finish: async (_id, status, error) => {
      seen.finish = { status, error };
    },
    markApplied: async (_cluster, applied, endpoints) => {
      seen.applied = applied;
      seen.endpoints = endpoints;
    },
  };
  return { seen, store };
}

/** Lease that stays held for `holdCalls` checks, then reports it lost. */
function lease(holdCalls = Infinity) {
  let n = 0;
  return {
    held: () => {
      n++;
      return n <= holdCalls;
    },
  };
}

describe("apply: success", () => {
  it("changes every node in order, records what it applied, and marks the endpoints live", async () => {
    const plan = planFor(["lb1", "lb2"]);
    const nodes = { lb1: fakeNode("lb1"), lb2: fakeNode("lb2") };
    const { seen, store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [{ id: "e1", state: "live", lastError: null }], lease: lease() },
      { ops: async (id) => nodes[id as "lb1" | "lb2"].ops, verify: () => [], store },
    );
    expect(status).toBe("succeeded");
    expect(nodes.lb1.calls).toEqual(["storage", "transact 1"]);
    expect(nodes.lb2.calls).toEqual(["storage", "transact 1"]);
    expect(seen.revert).toEqual({ lb1: "raw-of-lb1", lb2: "raw-of-lb2" });
    expect(Object.keys(seen.applied ?? {})).toEqual(["lb1", "lb2"]);
    expect(seen.applied?.lb1?.["backend app"]).toBeDefined();
    expect(seen.endpoints).toEqual([{ id: "e1", state: "live", lastError: null }]);
    expect(seen.finish?.status).toBe("succeeded");
  });
});

describe("apply: failures and reverts", () => {
  it("a failure on the second node puts back both nodes and records no applied state", async () => {
    const plan = planFor(["lb1", "lb2"]);
    const nodes = { lb1: fakeNode("lb1"), lb2: fakeNode("lb2", { failTransact: true }) };
    const { seen, store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease() },
      { ops: async (id) => nodes[id as "lb1" | "lb2"].ops, verify: () => [], store },
    );
    expect(status).toBe("reverted");
    expect(nodes.lb1.calls).toContain("restore raw-of-lb1");
    expect(nodes.lb2.calls).toContain("restore raw-of-lb2");
    expect(seen.applied).toBeNull();
    expect(seen.finish?.error).toMatch(/validation error/);
  });

  it("reports revert_failed when a node cannot be put back", async () => {
    const plan = planFor(["lb1", "lb2"]);
    const nodes = { lb1: fakeNode("lb1", { failRestore: true }), lb2: fakeNode("lb2", { failTransact: true }) };
    const { seen, store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease() },
      { ops: async (id) => nodes[id as "lb1" | "lb2"].ops, verify: () => [], store },
    );
    expect(status).toBe("revert_failed");
    expect(seen.finish?.error).toMatch(/Reverting failed on 1 node/);
    expect(seen.applied).toBeNull();
  });

  it("a health other than up fails the node and reverts it", async () => {
    const plan = planFor(["lb1"]);
    const nodes = { lb1: fakeNode("lb1", { health: "down" }) };
    const { store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease() },
      { ops: async (id) => nodes[id as "lb1"].ops, verify: () => [], store },
    );
    expect(status).toBe("reverted");
    expect(nodes.lb1.calls).toContain("restore raw-of-lb1");
  });

  it("a node that does not match the plan after the change fails the apply", async () => {
    const plan = planFor(["lb1"]);
    const nodes = { lb1: fakeNode("lb1") };
    const { seen, store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease() },
      { ops: async (id) => nodes[id as "lb1"].ops, verify: () => ["add backend app"], store },
    );
    expect(status).toBe("reverted");
    expect(seen.finish?.error).toMatch(/does not match the plan after the change: add backend app/);
  });

  it("stops before the next node when the lease is lost, and does not revert the nodes already changed", async () => {
    const plan = planFor(["lb1", "lb2"]);
    const nodes = { lb1: fakeNode("lb1"), lb2: fakeNode("lb2") };
    const { seen, store } = fakeStore();
    // Held for the first node's check only.
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease(1) },
      { ops: async (id) => nodes[id as "lb1" | "lb2"].ops, verify: () => [], store },
    );
    expect(status).toBe("failed");
    expect(nodes.lb1.calls).toEqual(["storage", "transact 1"]);
    expect(nodes.lb2.calls).toEqual([]);
    expect(seen.applied).toBeNull();
    expect(seen.finish?.error).toMatch(/lock was lost/);
  });

  it("fails before any change when a node cannot be read for its revert", async () => {
    const plan = planFor(["lb1"]);
    const { seen, store } = fakeStore();
    const status = await runApply(
      { applyId: "a1", clusterId: "c1", plan, endpoints: [], lease: lease() },
      {
        ops: async () => {
          throw new Error("connection refused");
        },
        verify: () => [],
        store,
      },
    );
    expect(status).toBe("failed");
    expect(seen.finish?.error).toMatch(/could not be read before the apply: connection refused/);
  });
});
