import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore } from "../src/load-balancers/dataplane/dataplane-client";
import type { NodeConnection } from "../src/load-balancers/net/pinned";
import { setServerStateOnNode } from "../src/load-balancers/ops/server-state";

/**
 * Drain and ready on the trial nodes (opt-in: LB_HARNESS=1; the copy is started as in load-balancers-adopt.harness.test.ts).
 * Changes the runtime state of web2 in web_default on both nodes, and puts it back to ready in afterAll. Nothing else changes.
 */

const enabled = process.env.LB_HARNESS === "1";
const SUBNET = process.env.LB_HARNESS_SUBNET ?? "10.211.81";
const RUN_DIR = process.env.LB_HARNESS_RUN_DIR ?? resolve(__dirname, "../../../tests/loadbalancers/run-lbadopt");
const PASSWORD = "trial-api-pass-2026";

const memory: NodeStateStore = { degradedReason: async () => "", setDegraded: async () => undefined };

function connection(name: "lb1" | "lb2"): NodeConnection {
  const pem = readFileSync(resolve(RUN_DIR, "certs", `${name}.pem`), "utf8");
  return {
    nodeId: name,
    apiUrl: `https://${SUBNET}.${name === "lb1" ? 11 : 12}:5555`,
    username: "admin",
    password: PASSWORD,
    tlsFingerprint: new X509Certificate(pem).fingerprint256,
  };
}

const NODES = ["lb1", "lb2"] as const;
const stateOf = async (client: DataplaneClient, backend: string, server: string): Promise<string | undefined> =>
  (await client.listRuntimeServers(backend)).find((s) => s.name === server)?.admin_state;

describe.skipIf(!enabled)("server state on the trial nodes (LB_HARNESS=1)", () => {
  afterAll(async () => {
    for (const name of NODES) {
      await setServerStateOnNode(new DataplaneClient(connection(name), memory), { backend: "web_default", server: "web2", state: "ready" });
    }
  });

  it("drains and returns web2 on both nodes, reading the state back each time", async () => {
    for (const name of NODES) {
      const client = new DataplaneClient(connection(name), memory);
      expect(await setServerStateOnNode(client, { backend: "web_default", server: "web2", state: "drain" })).toEqual({ ok: true, error: null });
      expect(await stateOf(client, "web_default", "web2")).toBe("drain");
      expect(await setServerStateOnNode(client, { backend: "web_default", server: "web2", state: "ready" })).toEqual({ ok: true, error: null });
      expect(await stateOf(client, "web_default", "web2")).toBe("ready");
    }
  });

  it("maintenance shows as down, and a backend the node does not have is left alone", async () => {
    const client = new DataplaneClient(connection("lb1"), memory);
    expect(await setServerStateOnNode(client, { backend: "web_default", server: "web1", state: "maint" })).toEqual({ ok: true, error: null });
    const maint = (await client.listRuntimeServers("web_default")).find((s) => s.name === "web1");
    expect(maint?.admin_state).toBe("maint");
    expect(maint?.operational_state).toBe("down");
    expect(await setServerStateOnNode(client, { backend: "web_default", server: "web1", state: "ready" })).toEqual({ ok: true, error: null });

    const absent = await setServerStateOnNode(client, { backend: "no_such_backend", server: "web1", state: "drain" });
    expect(absent.ok).toBe(false);
  });
});
