import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import "reflect-metadata";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { PERMISSIONS } from "@lampstand/shared";
import * as schema from "../src/db/schema";
import { OPERATIONAL_ONLY_KEY } from "../src/auth/operational-only.decorator";
import { REQUIRED_PERMISSIONS_KEY } from "../src/auth/permissions.decorator";
import { SESSION_ONLY_KEY } from "../src/auth/session-only.decorator";
import { AUDIT_KEY } from "../src/audit/audit.decorator";
import { LoadBalancersController } from "../src/load-balancers/core/load-balancers.controller";

/**
 * Load balancer core (docs/load-balancers.md, phase 1): clusters, nodes and the module's settings against a real database.
 * Checks the rules that protect a node: the password is stored encrypted and never returned, changing a node's address or
 * user name needs the password again, loopback and link-local addresses are refused, duplicate cluster names are a 409,
 * and deleting a cluster takes its nodes with it. Run on CockroachDB and YugabyteDB; it empties the load balancer tables
 * and the loadbalancers.* settings. Never point it at a live stack.
 */
const url = process.env.TEST_DATABASE_URL;
const NODE_A = { name: "lb1", apiUrl: "https://10.0.0.11:5555", username: "lbadmin", password: "first-pass", tlsFingerprint: "AA:".repeat(31) + "AA", position: 0 };
const NODE_B = { name: "lb2", apiUrl: "https://10.0.0.12:5555", username: "lbadmin", password: "second-pass", tlsFingerprint: "BB:".repeat(31) + "BB", position: 1 };

/** The guards and audit flags on the routes (no database needed). */
describe("load balancer route guards", () => {
  const proto = LoadBalancersController.prototype as unknown as Record<string, unknown>;
  const has = (method: string, key: string) => Reflect.getMetadata(key, proto[method] as object) === true;

  it("keeps credentials and addresses to a browser session, and marks node changes operational", () => {
    expect(has("createNode", SESSION_ONLY_KEY)).toBe(true);
    expect(has("updateNode", SESSION_ONLY_KEY)).toBe(true);
    expect(has("putSettings", SESSION_ONLY_KEY)).toBe(true);
    expect(has("createNode", OPERATIONAL_ONLY_KEY)).toBe(true);
    expect(has("updateNode", OPERATIONAL_ONLY_KEY)).toBe(true);
    expect(has("deleteNode", OPERATIONAL_ONLY_KEY)).toBe(true);
    expect(has("probe", OPERATIONAL_ONLY_KEY)).toBe(true);
    expect(has("listClusters", SESSION_ONLY_KEY)).toBe(false);
  });

  it("audits every change", () => {
    for (const m of ["createCluster", "updateCluster", "deleteCluster", "createNode", "updateNode", "deleteNode", "putSettings"]) {
      expect(Reflect.getMetadata(AUDIT_KEY, proto[m] as object), m).toBeTruthy();
    }
  });

  it("asks for the module's permissions: read for reads, admin for changes", () => {
    const perms = (m: string): unknown => Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[m] as object);
    expect(JSON.stringify(perms("listClusters"))).toContain(PERMISSIONS.LOADBALANCERS_READ_ANY);
    expect(JSON.stringify(perms("createCluster"))).toContain(PERMISSIONS.LOADBALANCERS_ADMIN);
    expect(JSON.stringify(perms("putSettings"))).toContain(PERMISSIONS.LOADBALANCERS_ADMIN);
  });
});

describe.skipIf(!url)("load balancer core against a database", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let nodes: import("../src/load-balancers/core/load-balancer-nodes.service").LoadBalancerNodes;
  let settingsSvc: import("../src/load-balancers/core/load-balancer-settings.service").LoadBalancerSettings;
  let rawSettings: (key: string) => Promise<string | undefined>;

  beforeAll(async () => {
    process.env.AUTH_SECRET ??= "load-balancer-core-test-secret-0123456789";
    pool = new Pool({ connectionString: url, max: 4 });
    db = drizzle(pool, { schema });
    const { LoadBalancerNodes } = await import("../src/load-balancers/core/load-balancer-nodes.service");
    const { LoadBalancerSettings } = await import("../src/load-balancers/core/load-balancer-settings.service");
    const { SettingsService } = await import("../src/settings/settings.service");
    // The settings service only publishes cache changes on the cluster bus; a single process needs no bus.
    const bus = { publish: () => undefined, onEvent: () => undefined } as never;
    const realSettings = new SettingsService(db as never, bus);
    nodes = new LoadBalancerNodes(db as never);
    settingsSvc = new LoadBalancerSettings(realSettings);
    rawSettings = async (key) => {
      const r = await pool.query("SELECT value FROM settings WHERE key = $1", [key]);
      return r.rows[0]?.value as string | undefined;
    };
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM lb_clusters");
    await pool.query("DELETE FROM settings WHERE key LIKE 'loadbalancers.%'");
  });

  afterAll(async () => {
    await pool?.end();
  });

  const expectStatus = async (p: Promise<unknown>, cls: new (...a: never[]) => Error) => {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(cls);
    return err as Error;
  };

  it("creates a cluster, lists it, and answers 409 for a name already in use", async () => {
    const c = await nodes.createCluster({ name: "Front", virtualIp: "10.0.0.10", publicAddress: "", notes: "" });
    expect(c.nodes).toEqual([]);
    expect(c.virtualIp).toBe("10.0.0.10");
    await expectStatus(nodes.createCluster({ name: "Front", virtualIp: "", publicAddress: "", notes: "" }), ConflictException);
    const list = await nodes.listClusters();
    expect(list.map((x) => x.name)).toEqual(["Front"]);
  });

  it("answers 409 when a rename collides, and 404 for a missing cluster", async () => {
    await nodes.createCluster({ name: "A", virtualIp: "", publicAddress: "", notes: "" });
    const b = await nodes.createCluster({ name: "B", virtualIp: "", publicAddress: "", notes: "" });
    await expectStatus(nodes.updateCluster(b.id, { name: "A" }), ConflictException);
    await expectStatus(nodes.getCluster("00000000-0000-4000-8000-000000000000"), NotFoundException);
  });

  it("stores a node's password encrypted, never returns it, and gives it back only to the node client", async () => {
    const c = await nodes.createCluster({ name: "Front", virtualIp: "", publicAddress: "", notes: "" });
    const node = await nodes.createNode(c.id, NODE_A);
    expect(node.password).toBe("[saved]");
    expect(JSON.stringify(node)).not.toContain("first-pass");
    const [row] = (await pool.query("SELECT password_enc FROM lb_nodes WHERE id = $1", [node.id])).rows as { password_enc: string }[];
    expect(row!.password_enc.startsWith("enc:v1:")).toBe(true);
    expect(row!.password_enc).not.toContain("first-pass");
    const conn = await nodes.nodeConnection(node.id);
    expect(conn).toEqual({ nodeId: node.id, apiUrl: NODE_A.apiUrl, username: "lbadmin", password: "first-pass", tlsFingerprint: NODE_A.tlsFingerprint });
  });

  it("lists nodes in apply order and removes them with their cluster", async () => {
    const c = await nodes.createCluster({ name: "Front", virtualIp: "", publicAddress: "", notes: "" });
    await nodes.createNode(c.id, NODE_B);
    await nodes.createNode(c.id, NODE_A);
    const got = await nodes.getCluster(c.id);
    expect(got.nodes.map((n) => n.name)).toEqual(["lb1", "lb2"]);
    await nodes.deleteCluster(c.id);
    const left = await pool.query("SELECT count(*)::int AS n FROM lb_nodes WHERE cluster_id = $1", [c.id]);
    expect(Number((left.rows[0] as { n: number }).n)).toBe(0);
    await expectStatus(nodes.getNode(c.id), NotFoundException);
  });

  it("refuses an address on this machine or link-local, and a password of [saved]", async () => {
    const c = await nodes.createCluster({ name: "Front", virtualIp: "", publicAddress: "", notes: "" });
    await expectStatus(nodes.createNode(c.id, { ...NODE_A, apiUrl: "https://127.0.0.1:5555" }), BadRequestException);
    await expectStatus(nodes.createNode(c.id, { ...NODE_A, apiUrl: "https://169.254.169.254:5555" }), BadRequestException);
    await expectStatus(nodes.createNode(c.id, { ...NODE_A, password: "[saved]" }), BadRequestException);
    // A private LAN address is the point, and stays allowed.
    const ok = await nodes.createNode(c.id, { ...NODE_A, apiUrl: "https://192.168.20.5:5555" });
    expect(ok.apiUrl).toBe("https://192.168.20.5:5555");
  });

  it("needs the password again when the address or the user name changes", async () => {
    const c = await nodes.createCluster({ name: "Front", virtualIp: "", publicAddress: "", notes: "" });
    const node = await nodes.createNode(c.id, NODE_A);
    await expectStatus(nodes.updateNode(node.id, { apiUrl: "https://10.0.0.99:5555" }), BadRequestException);
    await expectStatus(nodes.updateNode(node.id, { username: "other", password: "[saved]" }), BadRequestException);
    // A name or position change keeps the stored password.
    await nodes.updateNode(node.id, { name: "renamed", position: 3 });
    expect((await nodes.nodeConnection(node.id)).password).toBe("first-pass");
    // With the password entered again, the address and the user name can change, and the new password is stored.
    const moved = await nodes.updateNode(node.id, { apiUrl: "https://10.0.0.99:5555", username: "ops", password: "new-pass" });
    expect(moved.apiUrl).toBe("https://10.0.0.99:5555");
    expect(moved.password).toBe("[saved]");
    const conn = await nodes.nodeConnection(node.id);
    expect(conn.password).toBe("new-pass");
    expect(conn.username).toBe("ops");
  });

  it("answers 404 for a missing node", async () => {
    await expectStatus(nodes.updateNode("00000000-0000-4000-8000-000000000000", { name: "x" }), NotFoundException);
    await expectStatus(nodes.deleteNode("00000000-0000-4000-8000-000000000000"), NotFoundException);
  });

  it("reads and writes the module's settings, keeping a stored token on [saved] and encrypting it", async () => {
    const empty = await settingsSvc.read();
    expect(empty).toEqual({ acmeEmail: "", acmeDirectory: "production", acmeCustomUrl: "", dnsResolvers: "1.1.1.1, 8.8.8.8, 9.9.9.9", cloudflareToken: "" });

    const saved = await settingsSvc.write({ acmeEmail: "ops@example.org", acmeDirectory: "staging", acmeCustomUrl: "", dnsResolvers: "", cloudflareToken: "cf-token-1" }, null);
    expect(saved.cloudflareToken).toBe("[saved]");
    expect(JSON.stringify(saved)).not.toContain("cf-token-1");
    expect((await rawSettings("loadbalancers.cloudflare_token"))?.startsWith("enc:v1:")).toBe(true);

    // [saved] keeps the token; the other values change.
    const kept = await settingsSvc.write({ acmeEmail: "", acmeDirectory: "production", acmeCustomUrl: "", dnsResolvers: "", cloudflareToken: "[saved]" }, null);
    expect(kept.cloudflareToken).toBe("[saved]");
    expect(kept.acmeDirectory).toBe("production");

    // An empty token removes it.
    const removed = await settingsSvc.write({ acmeEmail: "", acmeDirectory: "production", acmeCustomUrl: "", dnsResolvers: "", cloudflareToken: "" }, null);
    expect(removed.cloudflareToken).toBe("");
  });

  it("refuses a custom directory without an address, and a custom address that is not https or is on this machine", async () => {
    await expectStatus(
      settingsSvc.write({ acmeEmail: "", acmeDirectory: "custom", acmeCustomUrl: "", dnsResolvers: "", cloudflareToken: "[saved]" }, null),
      BadRequestException,
    );
    await expectStatus(
      settingsSvc.write({ acmeEmail: "", acmeDirectory: "custom", acmeCustomUrl: "http://acme.example.org/dir", dnsResolvers: "", cloudflareToken: "[saved]" }, null),
      BadRequestException,
    );
    await expectStatus(
      settingsSvc.write({ acmeEmail: "", acmeDirectory: "custom", acmeCustomUrl: "https://127.0.0.1:14000/dir", dnsResolvers: "", cloudflareToken: "[saved]" }, null),
      BadRequestException,
    );
    // Nothing was written by the refused attempts.
    expect(await rawSettings("loadbalancers.acme_directory")).toBeUndefined();
    const ok = await settingsSvc.write({ acmeEmail: "", acmeDirectory: "custom", acmeCustomUrl: "https://pebble.lan:14000/dir", dnsResolvers: "", cloudflareToken: "[saved]" }, null);
    expect(ok.acmeCustomUrl).toBe("https://pebble.lan:14000/dir");
  });
});
