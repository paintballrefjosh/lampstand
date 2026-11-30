import { describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore, type NodeTransport } from "../src/load-balancers/dataplane/dataplane-client";
import type { NodeConnection, NodeResponse } from "../src/load-balancers/net/pinned";
import { setServerStateOnNode } from "../src/load-balancers/ops/server-state";

/**
 * Server state (drain, maint, ready) on one node, against an in-memory Data Plane API (docs/load-balancers.md, phase 4). The
 * node is a fake whose answers have the trial's shapes (apps/api/test/fixtures/load-balancers/servers). Nothing reaches a network.
 */

const CONNECTION: NodeConnection = {
  nodeId: "lb1",
  apiUrl: "https://10.0.0.11:5555",
  username: "admin",
  password: "not-a-real-password",
  tlsFingerprint: "AA:".repeat(31) + "AA",
};

const memory: NodeStateStore = { degradedReason: async () => "", setDegraded: async () => undefined };
const SERVICES = "/v3/services/haproxy";

interface FakeNode {
  backends: string[];
  /** Runtime server state by backend name. */
  servers: Record<string, { name: string; admin_state: string }[]>;
  /** A PUT answers 200 but changes nothing (the read-back must catch it). */
  ignorePut?: boolean;
  /** Every PUT answers this status instead. */
  putStatus?: number;
  puts: string[];
}

function fakeNode(overrides: Partial<FakeNode> = {}): FakeNode {
  return {
    backends: ["web_default", "web_app1"],
    servers: {
      web_default: [
        { name: "web1", admin_state: "ready" },
        { name: "web2", admin_state: "ready" },
      ],
    },
    puts: [],
    ...overrides,
  };
}

function transportFor(node: FakeNode): NodeTransport {
  return async (_conn, method, path, options): Promise<NodeResponse> => {
    const respond = (status: number, body: unknown): NodeResponse => ({
      status,
      contentType: "application/json",
      headers: {},
      text: JSON.stringify(body),
    });
    if (method === "GET" && path === `${SERVICES}/configuration/version`) return respond(200, 1);
    if (method === "GET" && path === `${SERVICES}/configuration/backends`) return respond(200, node.backends.map((name) => ({ name })));
    const m = /^\/v3\/services\/haproxy\/runtime\/backends\/([^/]+)\/servers(?:\/([^/?]+))?$/.exec(path);
    if (!m) return respond(404, { code: 404, message: `not faked: ${method} ${path}` });
    const backend = decodeURIComponent(m[1]!);
    const list = node.servers[backend] ?? [];
    if (method === "GET" && !m[2]) {
      return respond(200, list.map((s) => ({ ...s, id: s.name, address: "10.0.0.1", port: 8080, operational_state: "up" })));
    }
    if (method === "PUT" && m[2]) {
      const server = decodeURIComponent(m[2]);
      node.puts.push(`${backend}/${server}`);
      if (node.putStatus) return respond(node.putStatus, { code: 500, message: "refused" });
      const target = list.find((s) => s.name === server);
      if (!target) return respond(404, { code: 404, message: "no such server" });
      const body = options?.body as { admin_state: string };
      if (!node.ignorePut) target.admin_state = body.admin_state;
      return respond(200, { ...target, id: target.name, address: "10.0.0.1", port: 8080, operational_state: "up" });
    }
    return respond(404, { code: 404, message: `not faked: ${method} ${path}` });
  };
}

const clientFor = (fake: FakeNode): DataplaneClient => new DataplaneClient(CONNECTION, memory, transportFor(fake));

describe("setServerStateOnNode", () => {
  it("drains a server that exists and reads the new state back", async () => {
    const fake = fakeNode();
    const outcome = await setServerStateOnNode(clientFor(fake), { backend: "web_default", server: "web2", state: "drain" });
    expect(outcome).toEqual({ ok: true, error: null });
    expect(fake.servers.web_default!.find((s) => s.name === "web2")!.admin_state).toBe("drain");
    expect(fake.puts).toEqual(["web_default/web2"]);
  });

  it("changes nothing on a node that has no such backend", async () => {
    const fake = fakeNode({ backends: ["web_app1"] });
    const outcome = await setServerStateOnNode(clientFor(fake), { backend: "web_default", server: "web2", state: "maint" });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("no backend web_default");
    expect(fake.puts).toEqual([]);
  });

  it("changes nothing when the backend has no such server", async () => {
    const fake = fakeNode();
    const outcome = await setServerStateOnNode(clientFor(fake), { backend: "web_default", server: "web9", state: "drain" });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("no server web9");
    expect(fake.puts).toEqual([]);
  });

  it("reports a node that did not take the change, from the read-back", async () => {
    const fake = fakeNode({ ignorePut: true });
    const outcome = await setServerStateOnNode(clientFor(fake), { backend: "web_default", server: "web1", state: "maint" });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("did not take the change");
  });

  it("lets a refused change through as an error for the caller to report", async () => {
    const fake = fakeNode({ putStatus: 500 });
    await expect(setServerStateOnNode(clientFor(fake), { backend: "web_default", server: "web1", state: "drain" })).rejects.toThrow();
  });
});
