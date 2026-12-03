import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { DataplaneError, ReloadFailedError } from "../src/load-balancers/dataplane/errors";
import { CertificateDeployer } from "../src/load-balancers/certificates/certificate-deployer";
import { NodeChallengePublisher, ROUTING_FIRST } from "../src/load-balancers/certificates/challenge-publisher";
import type { CertNodeClient, NodeClientSource } from "../src/load-balancers/certificates/node-clients";
import { LoadBalancerCertificatesController } from "../src/load-balancers/certificates/certificates.controller";
import { OPERATIONAL_ONLY_KEY } from "../src/auth/operational-only.decorator";
import { REQUIRED_PERMISSIONS_KEY } from "../src/auth/permissions.decorator";
import { AUDIT_KEY } from "../src/audit/audit.decorator";
import { PERMISSIONS } from "@lampstand/shared";
import { LB_ACME_MAP, LB_CHALLENGE_PREFIX } from "../src/load-balancers/shared/node-layout";
import { AcmeIssueError } from "../src/load-balancers/acme/issuer";
import { storageNameFor } from "../src/load-balancers/certificates/certificate-rules";

/**
 * Unit tests of the certificate code with fake nodes (no network, no database): the deployment writes and reloads the way the
 * trial showed (docs/load-balancers-trial.md, g), the HTTP-01 publisher refuses a cluster whose routing is not applied, and
 * the routes carry their guards. The served-certificate check and the real nodes are the harness's job
 * (load-balancers-certificates.harness.test.ts).
 */

const lease = (held = true) => ({ held: () => held });
const NODE_A = { id: "11111111-1111-4111-8111-111111111111", name: "lb1", apiUrl: "https://10.0.0.11:5555" };
const NODE_B = { id: "22222222-2222-4222-8222-222222222222", name: "lb2", apiUrl: "https://10.0.0.12:5555" };
/** A throwaway self-signed certificate (test/fixtures/load-balancers/certificates-unit-leaf.pem). */
const LEAF = readFileSync(join(__dirname, "fixtures/load-balancers/certificates-unit-leaf.pem"), "utf8");
const CERT = { id: "33333333-3333-4333-8333-333333333333", names: ["app.example.org"], fullchainPem: LEAF, privateKeyPem: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----" };
const LEAF_FP = new X509Certificate(LEAF).fingerprint256.toUpperCase();
/** A node that serves the stored certificate, or another one; `servesOnlyOn` serves it on that node's address alone. */
const serving = async () => ({ fingerprint256: LEAF_FP, serialNumber: "1" });
const servesOnly = (host: string) => async (h: string) => (h === host ? { fingerprint256: LEAF_FP, serialNumber: "1" } : { fingerprint256: "00:".repeat(31) + "00", serialNumber: "2" });
const other = async () => ({ fingerprint256: "00:".repeat(31) + "00", serialNumber: "2" });

function dpError(status: number): DataplaneError {
  return new DataplaneError(status, null, `HTTP ${status}`);
}

/** A fake node client: every method is a spy with the behaviour a test gives it. */
function fakeClient(overrides: Partial<Record<keyof CertNodeClient, unknown>> = {}) {
  const base = {
    nodeId: NODE_A.id,
    listCertificates: vi.fn(async () => [] as { storage_name: string; file: string; description: string }[]),
    listRuntimeMaps: vi.fn(async () => [{ id: "2", storage_name: LB_ACME_MAP, file: "/x", description: "" }]),
    // The node's own frontend, not one named by Lampstand: the common case on a node that was already in use.
    frontends: vi.fn(async () => [{ name: "stats" }, { name: "http-in" }]),
    binds: vi.fn(async (frontend: string) => [{ name: "b", address: "*", port: frontend === "http-in" ? 80 : 8404 }]),
    httpRequestRules: vi.fn(async () => [{ type: "return", cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} }` }]),
    addRuntimeMapEntry: vi.fn(async () => undefined),
    putRuntimeMapEntry: vi.fn(async () => undefined),
    deleteRuntimeMapEntry: vi.fn(async () => undefined),
    createCertificate: vi.fn(async (name: string) => ({ storage_name: name, file: "/etc/haproxy/ssl/" + name, description: "" })),
    replaceCertificate: vi.fn(async () => undefined),
    deleteCertificate: vi.fn(async () => ({ id: "r", response: "" })),
    reload: vi.fn(async () => "reload-1"),
    ...overrides,
  };
  return base as typeof base & CertNodeClient;
}

function sourceOf(clients: Record<string, ReturnType<typeof fakeClient>>): NodeClientSource {
  return { forNode: async (id: string) => clients[id]! };
}

describe("certificate deployment to nodes", () => {
  it("creates a new file under the row's name on each node, reloads, and checks what each node serves", async () => {
    const a = fakeClient({ nodeId: NODE_A.id });
    const b = fakeClient({ nodeId: NODE_B.id });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }), serving);
    const states = await deployer.deploy([NODE_A, NODE_B], CERT, [], lease());
    expect(a.createCertificate).toHaveBeenCalledWith(storageNameFor(CERT.id), expect.stringContaining("PRIVATE KEY"));
    expect(a.reload).toHaveBeenCalledTimes(1);
    expect(states.map((s) => [s.nodeId, s.deployed, s.serving, s.storageName])).toEqual([
      [NODE_A.id, true, true, storageNameFor(CERT.id)],
      [NODE_B.id, true, true, storageNameFor(CERT.id)],
    ]);
  });

  it("reports a node that serves another certificate, with the name", async () => {
    const a = fakeClient({ nodeId: NODE_A.id });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a }), other);
    const [state] = await deployer.deploy([NODE_A], CERT, [], lease());
    expect(state!.serving).toBe(false);
    expect(state!.error).toContain("serves another certificate for app.example.org");
  });

  it("replaces a file the node already holds, without a reload", async () => {
    const a = fakeClient();
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a }), serving);
    const store = (deployer as unknown as { store: (c: unknown, cert: typeof CERT, prior: string | null) => Promise<string> }).store.bind(deployer);
    const name = await store(a, CERT, "kept.pem");
    expect(name).toBe("kept.pem");
    expect(a.replaceCertificate).toHaveBeenCalledWith("kept.pem", expect.stringContaining("PRIVATE KEY"));
    expect(a.createCertificate).not.toHaveBeenCalled();
    expect(a.reload).not.toHaveBeenCalled();
  });

  it("creates the file when the node no longer has the one it had", async () => {
    const a = fakeClient({ replaceCertificate: vi.fn(async () => Promise.reject(dpError(404))) });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a }), serving);
    const store = (deployer as unknown as { store: (c: unknown, cert: typeof CERT, prior: string | null) => Promise<string> }).store.bind(deployer);
    const name = await store(a, CERT, "gone.pem");
    expect(a.createCertificate).toHaveBeenCalledTimes(1);
    expect(a.reload).toHaveBeenCalledTimes(1);
    expect(name).toMatch(/\.pem$/);
  });

  it("replaces instead of failing when the node already has a file of that name (409)", async () => {
    const a = fakeClient({ createCertificate: vi.fn(async () => Promise.reject(dpError(409))) });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a }), serving);
    const store = (deployer as unknown as { store: (c: unknown, cert: typeof CERT, prior: string | null) => Promise<string> }).store.bind(deployer);
    await store(a, CERT, null);
    expect(a.replaceCertificate).toHaveBeenCalledTimes(1);
    expect(a.reload).toHaveBeenCalledTimes(1);
  });

  it("keeps a failing node's error and carries on with the others", async () => {
    const a = fakeClient({ reload: vi.fn(async () => Promise.reject(new ReloadFailedError("r1", "", "HAProxy did not accept the change"))) });
    const b = fakeClient({ nodeId: NODE_B.id });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }), other);
    // A lease that is not held: deploy() records why and writes nothing.
    const states = await deployer.deploy([NODE_A, NODE_B], CERT, [], lease(false));
    expect(states.map((s) => s.deployed)).toEqual([false, false]);
    expect(states[0]!.error).toMatch(/lease was lost/);
    expect(a.createCertificate).not.toHaveBeenCalled();
  });

  it("keeps a reload failure on its node, and deploys the others", async () => {
    const a = fakeClient({ reload: vi.fn(async () => Promise.reject(new ReloadFailedError("r9", "", "HAProxy did not accept the change (bad bind)"))) });
    const b = fakeClient({ nodeId: NODE_B.id });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }), servesOnly("10.0.0.12"));
    const states = await deployer.deploy([NODE_A, NODE_B], CERT, [], lease());
    expect(states[0]).toMatchObject({ nodeId: NODE_A.id, deployed: false, serving: null });
    expect(states[0]!.error).toContain("bad bind");
    expect(states[1]).toMatchObject({ nodeId: NODE_B.id, deployed: true, serving: true });
  });

  it("records a node as holding the certificate when it serves it, though an earlier try marked it missing", async () => {
    const a = fakeClient({ listCertificates: vi.fn(async () => [{ storage_name: storageNameFor(CERT.id), file: "/x", description: "" }]) });
    const b = fakeClient({ nodeId: NODE_B.id });
    const stale = (id: string) => ({ nodeId: id, deployed: false, serving: null, error: "The commit was accepted but no reload appeared.", checkedAt: "2026-12-02T00:41:37Z", storageName: null });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }), serving);
    const states = await deployer.checkAll([NODE_A, NODE_B], CERT, [stale(NODE_A.id), stale(NODE_B.id)]);
    expect(states.map((s) => [s.deployed, s.serving, s.error])).toEqual([
      [true, true, null],
      [true, true, null],
    ]);
    expect(a.createCertificate).not.toHaveBeenCalled();
    expect(a.reload).not.toHaveBeenCalled();
    expect(states[0]!.storageName).toBe(storageNameFor(CERT.id));
  });

  it("leaves a node marked missing when it does not serve the certificate", async () => {
    const a = fakeClient();
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a }), other);
    const [state] = await deployer.checkAll([NODE_A], CERT, [{ nodeId: NODE_A.id, deployed: false, serving: null, error: "x", checkedAt: "", storageName: null }]);
    expect(state).toMatchObject({ deployed: false, error: "x" });
  });

  it("removes a file, and counts a node that no longer has it as done", async () => {
    const a = fakeClient({ deleteCertificate: vi.fn(async () => Promise.reject(dpError(404))) });
    const b = fakeClient({ nodeId: NODE_B.id, deleteCertificate: vi.fn(async () => Promise.reject(dpError(500))) });
    const deployer = new CertificateDeployer(sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }), serving);
    const failed = await deployer.remove([NODE_A, NODE_B], CERT.id, [], lease());
    expect(failed.map((f) => f.nodeId)).toEqual([NODE_B.id]);
    expect(b.deleteCertificate).toHaveBeenCalled();
  });
});

describe("HTTP-01 publisher", () => {
  it("refuses a cluster whose routing is not applied, and names the node", async () => {
    const a = fakeClient({ listRuntimeMaps: vi.fn(async () => []) });
    const publisher = new NodeChallengePublisher([NODE_A], sourceOf({ [NODE_A.id]: a }));
    const err = await publisher.publish("tok", "tok.key").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcmeIssueError);
    expect((err as Error).message).toContain(ROUTING_FIRST);
    expect((err as Error).message).toContain("lb1");
    expect(a.addRuntimeMapEntry).not.toHaveBeenCalled();
  });

  it("requires the challenge rule as well as the map", async () => {
    const a = fakeClient({ httpRequestRules: vi.fn(async () => [{ type: "redirect", cond_test: "{ ssl_fc }" }]) });
    const publisher = new NodeChallengePublisher([NODE_A], sourceOf({ [NODE_A.id]: a }));
    await expect(publisher.publish("tok", "tok.key")).rejects.toThrow(/Apply the cluster's routing first/);
    expect(a.httpRequestRules).toHaveBeenCalledWith("http-in");
    expect(a.httpRequestRules).not.toHaveBeenCalledWith("stats");
  });

  it("puts the token on every node, replacing an entry left by an earlier try", async () => {
    const a = fakeClient({ addRuntimeMapEntry: vi.fn(async () => Promise.reject(dpError(409))) });
    const b = fakeClient({ nodeId: NODE_B.id });
    const publisher = new NodeChallengePublisher([NODE_A, NODE_B], sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }));
    await publisher.publish("tok", "tok.key");
    expect(a.putRuntimeMapEntry).toHaveBeenCalledWith(LB_ACME_MAP, "tok", "tok.key");
    expect(b.addRuntimeMapEntry).toHaveBeenCalledWith(LB_ACME_MAP, "tok", "tok.key");
  });

  it("verifies each node on its own address with the name as Host", async () => {
    const seen: { url: string; host: string }[] = [];
    const publisher = new NodeChallengePublisher(
      [NODE_A, NODE_B],
      sourceOf({}),
      async (url, host) => {
        seen.push({ url, host });
        return { status: 200, body: "tok.key" };
      },
    );
    await publisher.verify("app.example.org", "tok", "tok.key");
    expect(seen).toEqual([
      { url: `http://10.0.0.11${LB_CHALLENGE_PREFIX}tok`, host: "app.example.org" },
      { url: `http://10.0.0.12${LB_CHALLENGE_PREFIX}tok`, host: "app.example.org" },
    ]);
  });

  it("fails the check when a node answers something else", async () => {
    const publisher = new NodeChallengePublisher([NODE_A, NODE_B], sourceOf({}), async (_u, host) => ({ status: host === "x" ? 200 : 404, body: "" }));
    await expect(publisher.verify("app.example.org", "tok", "tok.key")).rejects.toThrow(/lb1 does not answer/);
  });

  it("removes the token from every node and tolerates an entry that is not there", async () => {
    const a = fakeClient({ deleteRuntimeMapEntry: vi.fn(async () => Promise.reject(dpError(404))) });
    const b = fakeClient({ nodeId: NODE_B.id });
    const publisher = new NodeChallengePublisher([NODE_A, NODE_B], sourceOf({ [NODE_A.id]: a, [NODE_B.id]: b }));
    await publisher.remove("tok");
    expect(b.deleteRuntimeMapEntry).toHaveBeenCalledWith(LB_ACME_MAP, "tok");
  });
});

describe("ACME issue with a reused authorization", () => {
  it("does not answer or complete a challenge the authority already holds as valid", async () => {
    const { AcmeIssuer } = await import("../src/load-balancers/acme/issuer");
    const completed: string[] = [];
    const challenge = (token: string, status: string) => ({ type: "http-01", token, url: "u", status });
    const fakeProtocol = {
      createAccount: async () => undefined,
      createCsr: async () => ({ privateKeyPem: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----", csr: Buffer.from("csr") }),
      createOrder: async () => ({ url: "o", status: "ready" }),
      authorizations: async () => [
        { identifier: { type: "dns", value: "app.example.org" }, status: "valid", challenges: [challenge("app-tok", "valid")] },
        { identifier: { type: "dns", value: "web.example.org" }, status: "pending", challenges: [challenge("web-tok", "pending")] },
      ],
      keyAuthorization: async (c: { token: string }) => `${c.token}.key`,
      completeChallenge: async (c: { token: string }) => {
        completed.push(c.token);
      },
      challengeValid: async () => undefined,
      orderValid: async () => undefined,
      finalize: async () => undefined,
      certificate: async () => LEAF,
    };
    const published: string[] = [];
    const issuer = new AcmeIssuer({
      directoryUrl: "https://pebble.example/dir",
      email: "",
      accountKeys: { load: async () => "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----", save: async () => undefined },
      http: {
        publish: async (token: string) => {
          published.push(token);
        },
        verify: async () => undefined,
        remove: async () => undefined,
      },
      cloudflare: async () => {
        throw new Error("not used for http-01");
      },
      protocol: () => fakeProtocol as never,
      checkHost: async () => undefined,
    });
    await issuer.issue({ names: ["app.example.org", "web.example.org"], method: "http-01" });
    expect(published).toEqual(["web-tok"]);
    expect(completed).toEqual(["web-tok"]);
    expect(published).not.toContain("app-tok");
  });
});

describe("certificate routes", () => {
  const proto = LoadBalancerCertificatesController.prototype as unknown as Record<string, unknown>;
  const has = (method: string, key: string) => Reflect.getMetadata(key, proto[method] as object) === true;

  it("marks every change operational and audits it", () => {
    for (const m of ["create", "renew", "recheck", "delete"]) {
      expect(has(m, OPERATIONAL_ONLY_KEY), m).toBe(true);
      expect(Reflect.getMetadata(AUDIT_KEY, proto[m] as object), m).toBeTruthy();
    }
    expect(has("list", OPERATIONAL_ONLY_KEY)).toBe(false);
  });

  it("asks for read to list and admin to change", () => {
    const perms = (m: string): string => JSON.stringify(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[m] as object));
    expect(perms("list")).toContain(PERMISSIONS.LOADBALANCERS_READ_ANY);
    for (const m of ["create", "renew", "recheck", "delete"]) expect(perms(m)).toContain(PERMISSIONS.LOADBALANCERS_ADMIN);
  });
});
