import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore } from "../src/load-balancers/dataplane/dataplane-client";
import type { NodeConnection } from "../src/load-balancers/net/pinned";
import { analyseAdoption, type AdoptNodeText } from "../src/load-balancers/adopt/adoption-analysis";

/**
 * Adoption against the trial's real nodes, on the hand-written start configuration (opt-in: LB_HARNESS=1).
 * Start the copy first, from tests/loadbalancers:
 *   export LBTRIAL_PROJECT=lbadopt LBTRIAL_SUBNET_PREFIX=10.211.81 LBTRIAL_PORT_OFFSET=3000 LBTRIAL_RUN_DIR=$PWD/run-lbadopt
 *   source scripts/env.sh && docker compose -p lbadopt -f compose.yaml up -d --build lb1 lb2 web1 web2 && bash scripts/pin-certs.sh
 * Settings: LB_HARNESS_SUBNET (default 10.211.81) and LB_HARNESS_RUN_DIR (default tests/loadbalancers/run-lbadopt).
 * Only reads: nothing on the nodes changes. Tear the copy down with `docker compose -p lbadopt -f compose.yaml down -v`.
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

describe.skipIf(!enabled)("adoption on the trial nodes (LB_HARNESS=1)", () => {
  it("reads the start configuration on both nodes: identical, and every backend and route supported", async () => {
    const readable: AdoptNodeText[] = [];
    for (const name of ["lb1", "lb2"] as const) {
      const client = new DataplaneClient(connection(name), memory);
      readable.push({ nodeId: name, name, text: await client.rawConfig() });
    }
    const a = analyseAdoption({ readable, unreadable: [], managedBackends: new Set(), managedRoutes: new Set() });

    expect(a.adoptable.backends.map((b) => b.name).sort()).toEqual(["web_app1", "web_app2", "web_default"]);
    for (const b of a.adoptable.backends) expect(b.supported, `${b.name}: ${b.reason}`).toBe(true);
    expect(a.adoptable.routes.map((r) => `${r.domain}${r.pathPrefix}`).sort()).toEqual(["app1.lbtrial.test", "app2.lbtrial.test"]);
    for (const r of a.adoptable.routes) expect(r.supported, `${r.domain}: ${r.reason}`).toBe(true);
    expect(a.adoptable.backends.find((b) => b.name === "web_default")!.backend).toMatchObject({
      healthCheck: { type: "http", path: "/", intervalSec: 2 },
      servers: [
        { name: "web1", address: "web1", port: 8080, weight: 1, backup: false },
        { name: "web2", address: "web2", port: 8080, weight: 1, backup: false },
      ],
    });
  });
});
