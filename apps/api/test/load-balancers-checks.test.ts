import { describe, expect, it } from "vitest";
import type { LbCheckResult, LbNode, LbNodeCheck } from "@lampstand/shared";
import type { ClusterJobs } from "../src/cluster/cluster-jobs.service";
import type { LoadBalancerNodes } from "../src/load-balancers/core/load-balancer-nodes.service";
import { DataplaneClient, type NodeStateStore, type NodeTransport } from "../src/load-balancers/dataplane/dataplane-client";
import type { DataplaneFactory } from "../src/load-balancers/dataplane/dataplane.factory";
import { CertificateMismatchError, NodeRequestError, type NodeConnection, type NodeResponse } from "../src/load-balancers/net/pinned";
import { LoadBalancerChecks } from "../src/load-balancers/status/load-balancer-checks.service";
import { LoadBalancerReads } from "../src/load-balancers/status/load-balancer-reads.service";
import { fixtureBody } from "./load-balancers-fixture";

/**
 * The node checks and the node reads (docs/load-balancers.md, 3.2 and phase 1), with the nodes and the factory replaced by
 * fakes and the node answering from a route table. The captured answers of the trial are the healthy node.
 */

const ok = (text: string): NodeResponse => ({ status: 200, contentType: "application/json", headers: {}, text });
const status = (code: number, text = "{}"): NodeResponse => ({ status: code, contentType: "application/json", headers: {}, text });
const apiInfo = (version = "v3.2.21 b1330f53") => ok(JSON.stringify({ api: { version }, system: {} }));
const runtimeInfo = (version = "3.2.25-0ubuntu0.26.04.2") => ok(JSON.stringify({ info: { version } }));
const healthyRoutes = (): Record<string, (path: string) => NodeResponse> => ({
  "/v3/info$": () => apiInfo(),
  "/runtime/info$": () => runtimeInfo(),
  "/storage/maps$": () => ok("[]"),
  "/storage/ssl_certificates$": () => ok("[]"),
});

function connectionFor(nodeId: string): NodeConnection {
  return { nodeId, apiUrl: "https://10.0.0.11:5555", username: "admin", password: "s3cret-pass", tlsFingerprint: "AA:".repeat(31) + "AA" };
}

/** A transport that answers by the first matching path. A route may throw instead of answering. */
function transportFor(routes: Record<string, (path: string) => NodeResponse>): { transport: NodeTransport; paths: string[] } {
  const paths: string[] = [];
  const transport: NodeTransport = async (_node, method, path) => {
    paths.push(`${method} ${path}`);
    const hit = Object.entries(routes).find(([pattern]) => new RegExp(pattern).test(path));
    if (!hit) return status(599, '{"message":"no route"}');
    return hit[1](path);
  };
  return { transport, paths };
}

interface FakeNodes {
  degraded: string;
  siblings: LbNode[];
  recorded: LbNodeCheck[];
  clusterNodes: { id: string }[];
}

function fakes(initial: Partial<FakeNodes> = {}) {
  const state: FakeNodes = { degraded: "", siblings: [], recorded: [], clusterNodes: [], ...initial };
  const nodes = {
    degradedReason: async () => state.degraded,
    siblingNodes: async () => state.siblings,
    recordCheck: async (id: string, check: LbNodeCheck) => {
      state.recorded.push(check);
      return { id, lastCheck: check } as unknown as LbNode;
    },
    getCluster: async () => ({ nodes: state.clusterNodes }),
    listClusters: async () => [],
  };
  return { state, nodes: nodes as unknown as LoadBalancerNodes };
}

function factoryFor(perNode: Record<string, { transport: NodeTransport }>, storeFor: (id: string) => NodeStateStore = () => memoryStore()): DataplaneFactory {
  return {
    forNode: async (nodeId: string) => {
      const entry = perNode[nodeId];
      if (!entry) throw new Error(`no node ${nodeId}`);
      return new DataplaneClient(connectionFor(nodeId), storeFor(nodeId), entry.transport);
    },
  } as unknown as DataplaneFactory;
}

function memoryStore(): NodeStateStore {
  let reason = "";
  return {
    degradedReason: async () => reason,
    setDegraded: async (next: string) => {
      reason = next;
    },
  };
}

const jobs = { register: () => undefined } as unknown as ClusterJobs;

function checkerFor(nodeRoutes: Record<string, (path: string) => NodeResponse>, initial: Partial<FakeNodes> = {}) {
  const { transport, paths } = transportFor(nodeRoutes);
  const { state, nodes } = fakes(initial);
  const checks = new LoadBalancerChecks(nodes, factoryFor({ n1: { transport } }), jobs);
  return { checks, state, paths };
}

function resultOf(check: LbNodeCheck, key: string): LbCheckResult {
  const found = check.results.find((r) => r.key === key);
  if (!found) throw new Error(`no ${key} result in ${JSON.stringify(check.results.map((r) => r.key))}`);
  return found;
}

describe("checking a node", () => {
  it("passes a node with the tested versions and working storage, and stores the check", async () => {
    const { checks, state } = checkerFor(healthyRoutes());
    const node = await checks.checkNode("n1");
    expect(node).toMatchObject({ id: "n1" });
    const check = state.recorded[0]!;
    expect(check.status).toBe("ok");
    expect(check.haproxyVersion).toBe("3.2.25-0ubuntu0.26.04.2");
    expect(check.apiVersion).toBe("v3.2.21 b1330f53");
    for (const key of ["api_version", "runtime", "haproxy_version", "storage", "cluster_versions"]) {
      expect(resultOf(check, key).status).toBe("ok");
    }
  });

  it("fails HAProxy below 3.2, naming the version needed", async () => {
    const { checks, state } = checkerFor({ ...healthyRoutes(), "/runtime/info$": () => runtimeInfo("3.1.12-1ubuntu1") });
    await checks.checkNode("n1");
    const check = state.recorded[0]!;
    expect(check.status).toBe("fail");
    expect(resultOf(check, "haproxy_version").message).toContain("3.2 or newer is required; this node runs 3.1.12-1ubuntu1");
  });

  it("fails the Data Plane API below 3.2", async () => {
    const { checks, state } = checkerFor({ ...healthyRoutes(), "/v3/info$": () => apiInfo("v3.1.4 abcdef") });
    await checks.checkNode("n1");
    expect(resultOf(state.recorded[0]!, "api_version").status).toBe("fail");
    expect(state.recorded[0]!.status).toBe("fail");
  });

  it("warns above the newest tested series, without failing", async () => {
    const { checks, state } = checkerFor({ ...healthyRoutes(), "/runtime/info$": () => runtimeInfo("3.3.0") });
    await checks.checkNode("n1");
    expect(state.recorded[0]!.status).toBe("warn");
  });

  it("reports refused credentials and stops there", async () => {
    const { checks, state, paths } = checkerFor({ "/v3/info$": () => status(401, '{"code":401,"message":"unauthorized"}') });
    await checks.checkNode("n1");
    expect(resultOf(state.recorded[0]!, "credentials").status).toBe("fail");
    expect(paths).toEqual(["GET /v3/info"]);
  });

  it("reports a certificate that is not the pinned one as a certificate failure, with no request after it", async () => {
    const { transport, paths } = (() => {
      const sent: string[] = [];
      const t: NodeTransport = async (_n, method, path) => {
        sent.push(`${method} ${path}`);
        throw new CertificateMismatchError("AA:AA", "BB:BB");
      };
      return { transport: t, paths: sent };
    })();
    const { state, nodes } = fakes();
    const checks = new LoadBalancerChecks(nodes, factoryFor({ n1: { transport } }), jobs);
    await checks.checkNode("n1");
    expect(resultOf(state.recorded[0]!, "certificate").status).toBe("fail");
    expect(paths).toHaveLength(1);
  });

  it("reports a node that cannot be reached as a connection failure", async () => {
    const { transport } = (() => ({
      transport: (async () => {
        throw new NodeRequestError("The node could not be reached: connect ECONNREFUSED");
      }) as NodeTransport,
    }))();
    const { state, nodes } = fakes();
    const checks = new LoadBalancerChecks(nodes, factoryFor({ n1: { transport } }), jobs);
    await checks.checkNode("n1");
    expect(resultOf(state.recorded[0]!, "connection").message).toContain("ECONNREFUSED");
  });

  it("fails the runtime and the HAProxy version when the runtime socket does not answer", async () => {
    const { checks, state } = checkerFor({ ...healthyRoutes(), "/runtime/info$": () => status(500, '{"code":500,"message":"socket"}') });
    await checks.checkNode("n1");
    const check = state.recorded[0]!;
    expect(resultOf(check, "runtime").status).toBe("fail");
    expect(resultOf(check, "haproxy_version").status).toBe("fail");
    expect(check.status).toBe("fail");
  });

  it("names the storage that is not available", async () => {
    const { checks, state } = checkerFor({ ...healthyRoutes(), "/storage/maps$": () => status(500, '{"code":500,"message":"maps_dir missing"}') });
    await checks.checkNode("n1");
    const storage = resultOf(state.recorded[0]!, "storage");
    expect(storage.status).toBe("fail");
    expect(storage.message).toContain("map storage");
    expect(storage.message).toContain("maps_dir missing");
  });

  it("warns when another checked node of the cluster runs a different release", async () => {
    const sibling = { id: "n2", name: "lb2", lastCheck: { haproxyVersion: "3.2.24-1", apiVersion: "v3.2.21 b1330f53" } } as unknown as LbNode;
    const { checks, state } = checkerFor(healthyRoutes(), { siblings: [sibling] });
    await checks.checkNode("n1");
    const cluster = resultOf(state.recorded[0]!, "cluster_versions");
    expect(cluster.status).toBe("warn");
    expect(cluster.message).toContain("lb2 runs HAProxy 3.2.24-1");
    expect(state.recorded[0]!.status).toBe("warn");
  });

  it("warns about a node that is degraded, and never shows the password in a result", async () => {
    const { checks, state } = checkerFor(healthyRoutes(), { degraded: "Reload r4 failed: [ALERT] bind conflict" });
    await checks.checkNode("n1");
    expect(resultOf(state.recorded[0]!, "reload").status).toBe("warn");
    expect(JSON.stringify(state.recorded[0])).not.toContain("s3cret-pass");
  });

  it("checks every node of every cluster in the daily job, and survives one that fails", async () => {
    const { transport: good } = transportFor(healthyRoutes());
    const { transport: bad } = (() => ({ transport: (async () => { throw new NodeRequestError("down"); }) as NodeTransport }))();
    const seen: string[] = [];
    const nodes = {
      listClusters: async () => [{ nodes: [{ id: "bad" }, { id: "n1" }] }],
      degradedReason: async () => "",
      siblingNodes: async () => [],
      recordCheck: async (id: string, check: LbNodeCheck) => {
        seen.push(`${id}:${check.status}`);
        return { id } as unknown as LbNode;
      },
    } as unknown as LoadBalancerNodes;
    const checks = new LoadBalancerChecks(nodes, factoryFor({ bad: { transport: bad }, n1: { transport: good } }), jobs);
    await checks.checkAll();
    expect(seen).toEqual(["bad:fail", "n1:ok"]);
  });
});

describe("reading a node", () => {
  const stats = fixtureBody("stats/native.json");

  it("lists frontends with their status, and each backend's servers with drain or maint when set", async () => {
    const { transport } = transportFor({
      "/stats/native$": () => ok(stats),
      "/runtime/backends/.+/servers$": () =>
        ok(
          JSON.stringify([
            { id: "1", name: "web1", address: "10.211.77.31", port: 8080, admin_state: "ready", operational_state: "up" },
            { id: "2", name: "web2", address: "10.211.77.32", port: 8080, admin_state: "drain", operational_state: "up" },
          ]),
        ),
    });
    const reads = new LoadBalancerReads(fakes().nodes, factoryFor({ n1: { transport } }));
    const out = await reads.status("n1");
    const frontend = out.frontends.find((f) => f.name === "http-in");
    expect(frontend).toMatchObject({ status: "OPEN", sessions: 0 });
    expect(out.backends.length).toBeGreaterThan(0);
    expect(out.backends[0]!.servers.map((s) => s.status)).toEqual(["up", "drain"]);
  });

  it("shows the configuration with its secrets hidden, and the version", async () => {
    const { transport } = transportFor({
      "/configuration/version$": () => ok("4"),
      "/configuration/raw$": () => ok(fixtureBody("config/raw-get-after-one-change.json")),
    });
    const reads = new LoadBalancerReads(fakes().nodes, factoryFor({ n1: { transport } }));
    const out = await reads.config("n1");
    expect(out.version).toBe(4);
    expect(out.text).toContain("backend trial_test");
    expect(out.text).not.toContain("trial-api-pass-2026");
    expect(out.text).not.toMatch(/\$6\$/);
  });

  it("compares a cluster's nodes, lists the ones it cannot read, and does not call two nodes identical when it cannot compare", async () => {
    const after = JSON.parse(fixtureBody("config/raw-get-after-one-change.json")) as string;
    const without = after.replace(/backend trial_test[\s\S]*?(?=\n\S)/, "");
    const routesFor = (text: string) => transportFor({ "/configuration/raw$": () => ok(JSON.stringify(text)) }).transport;
    const { nodes, state } = fakes({ clusterNodes: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    const down: NodeTransport = async () => {
      throw new NodeRequestError("The node could not be reached: timed out");
    };
    const reads = new LoadBalancerReads(
      nodes,
      factoryFor({ a: { transport: routesFor(after) }, b: { transport: routesFor(without) }, c: { transport: down } }),
    );
    const out = await reads.differences("cluster");
    expect(out.comparable).toBe(true);
    expect(out.identical).toBe(false);
    expect(out.errors.map((e) => e.nodeId)).toEqual(["c"]);
    expect(out.differences.map((d) => d.section)).toContain("backend trial_test");
    expect(JSON.stringify(out)).not.toContain("trial-api-pass-2026");
    expect(state.recorded).toEqual([]);

    const single = new LoadBalancerReads(
      fakes({ clusterNodes: [{ id: "a" }] }).nodes,
      factoryFor({ a: { transport: routesFor(after) } }),
    );
    const one = await single.differences("cluster");
    expect(one).toMatchObject({ comparable: false, identical: false, differences: [] });
  });

  it("finds no difference between two identical nodes", async () => {
    const text = JSON.parse(fixtureBody("config/raw-get-after-one-change.json")) as string;
    const same = (): NodeTransport => transportFor({ "/configuration/raw$": () => ok(JSON.stringify(text)) }).transport;
    const { nodes } = fakes({ clusterNodes: [{ id: "a" }, { id: "b" }] });
    const reads = new LoadBalancerReads(nodes, factoryFor({ a: { transport: same() }, b: { transport: same() } }));
    expect(await reads.differences("cluster")).toMatchObject({ comparable: true, identical: true, differences: [], errors: [] });
  });
});
