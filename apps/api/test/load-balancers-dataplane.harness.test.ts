import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DataplaneClient, type NodeStateStore } from "../src/load-balancers/dataplane/dataplane-client";
import { DataplaneError, ReloadFailedError } from "../src/load-balancers/dataplane/errors";
import type { DpHttpRule, DpReload } from "../src/load-balancers/dataplane/types";
import type { NodeConnection } from "../src/load-balancers/net/pinned";
import { apiVersionResult, haproxyVersionResult } from "../src/load-balancers/status/check-rules";

/**
 * The Data Plane client against the real trial nodes (tests/loadbalancers, docs/load-balancers-trial.md). Opt-in: runs only
 * with LB_HARNESS=1, after `bash tests/loadbalancers/scripts/run-all.sh` (or the copy's own steps). Nothing else here
 * touches the host's services; it changes only the two trial nodes, and it puts each one back the way it found it.
 *
 * The nodes are reached on their container addresses (the outbound guard refuses 127.0.0.1). Settings, all optional:
 *   LB_HARNESS_SUBNET   the copy's first three octets (default 10.211.77; LBTRIAL_SUBNET_PREFIX of the copy)
 *   LB_HARNESS_RUN_DIR  the copy's run folder with certs/lb1.pem and certs/lb2.pem (default tests/loadbalancers/run)
 *   LB_HARNESS_PASSWORD the Data Plane API password of the trial userlist (default: the trial's own value)
 */

const enabled = process.env.LB_HARNESS === "1";
const SUBNET = process.env.LB_HARNESS_SUBNET ?? "10.211.77";
const RUN_DIR = process.env.LB_HARNESS_RUN_DIR ?? resolve(__dirname, "../../../tests/loadbalancers/run");
const PASSWORD = process.env.LB_HARNESS_PASSWORD ?? "trial-api-pass-2026";
const BACKEND = "lbclient_harness";
const CONFLICT_FRONTEND = "lbclient_conflict";
const MAP = "lbclient.map";
const STEP_MS = 120_000;

function memoryStore(): NodeStateStore & { reason: string } {
  const state = {
    reason: "",
    degradedReason: async () => state.reason,
    setDegraded: async (reason: string) => {
      state.reason = reason;
    },
  };
  return state;
}

function connection(name: "lb1" | "lb2"): NodeConnection {
  const pem = readFileSync(join(RUN_DIR, "certs", `${name}.pem`), "utf8");
  return {
    nodeId: name,
    apiUrl: `https://${SUBNET}.${name === "lb1" ? 11 : 12}:5555`,
    username: "admin",
    password: PASSWORD,
    tlsFingerprint: new X509Certificate(pem).fingerprint256,
  };
}

function selfSignedPem(dir: string, name: string): string {
  const key = join(dir, `${name}.key`);
  const cert = join(dir, `${name}.crt`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", `/CN=${name}.lbclient.test`], { stdio: "ignore" });
  return readFileSync(cert, "utf8") + readFileSync(key, "utf8");
}

/** The rule that answers /lbclient-map/<key> from the map (the same shape the trial found works, docs/load-balancers-trial.md, e). */
const mapRule = (): DpHttpRule => ({
  type: "return",
  cond: "if",
  cond_test: `{ path_beg /lbclient-map/ } { path,field(2,/),map_str(/etc/haproxy/maps/${MAP}),length gt 0 }`,
  return_status_code: 200,
  return_content_type: "text/plain",
  return_content_format: "lf-string",
  return_content: `%[path,field(2,/),map_str(/etc/haproxy/maps/${MAP})]`,
});

describe.skipIf(!enabled)("load balancer client against the trial nodes (LB_HARNESS=1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lb-harness-"));
  const lb1 = () => new DataplaneClient(connection("lb1"), memoryStore());
  const lb2 = () => new DataplaneClient(connection("lb2"), memoryStore());
  let originalRules: DpHttpRule[] = [];

  beforeAll(async () => {
    // Leftovers of an earlier run that stopped half way: remove them so each step starts from the file the trial left.
    for (const name of ["lb1", "lb2"] as const) {
      const c = new DataplaneClient(connection(name), memoryStore());
      const front = (await c.frontends()).map((f) => f.name);
      const hasBackend = (await c.backends()).some((b) => b.name === BACKEND);
      if (front.includes(CONFLICT_FRONTEND) || hasBackend) {
        await c.transaction(async (tx) => {
          if (front.includes(CONFLICT_FRONTEND)) await tx.deleteFrontend(CONFLICT_FRONTEND);
          if (hasBackend) await tx.deleteBackend(BACKEND);
        });
      }
    }
    originalRules = await lb1().httpRequestRules("http-in");
  }, STEP_MS);

  afterAll(async () => {
    // Put each node back: the rule and the map, the backend, the conflicting frontend and any certificate left over.
    for (const name of ["lb1", "lb2"] as const) {
      const c = new DataplaneClient(connection(name), memoryStore());
      try {
        const current = await c.httpRequestRules("http-in");
        const kept = current.filter((r) => !String(r.cond_test ?? "").includes(MAP));
        const hasBackend = (await c.backends()).some((b) => b.name === BACKEND);
        const hasConflict = (await c.frontends()).some((f) => f.name === CONFLICT_FRONTEND);
        if (hasBackend || hasConflict || kept.length !== current.length) {
          await c.transaction(async (tx) => {
            if (hasConflict) await tx.deleteFrontend(CONFLICT_FRONTEND);
            if (kept.length !== current.length) await tx.replaceHttpRequestRules("http-in", kept);
            if (hasBackend) await tx.deleteBackend(BACKEND);
          });
        }
        for (const cert of await c.listCertificates()) {
          if (cert.storage_name.startsWith("lbclient")) await c.deleteCertificate(cert.storage_name);
        }
        if ((await c.listStorageMaps()).some((m) => m.storage_name === MAP)) await c.deleteStorageMap(MAP);
      } catch {
        // Best effort: a failed cleanup is found by the next run's beforeAll, which removes what it can.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }, STEP_MS);

  it("answers the version and configuration calls, and both versions pass the checks", async () => {
    for (const c of [lb1(), lb2()]) {
      const api = await c.apiInfo();
      const haproxy = await c.runtimeInfo();
      expect(apiVersionResult(api.version).status).toBe("ok");
      expect(haproxyVersionResult(haproxy.version).status).toBe("ok");
      expect((await c.health()).haproxy).toBe("up");
      expect(typeof (await c.configVersion())).toBe("number");
      expect(await c.rawConfig()).toContain("frontend http-in");
    }
  }, STEP_MS);

  it("adds a backend with two servers in one transaction, and the node runs it after the reload", async () => {
    const c = lb1();
    const out = await c.transaction(async (tx) => {
      await tx.createBackend({ name: BACKEND, balance: { algorithm: "roundrobin" } });
      await tx.createServer(BACKEND, { name: "web1", address: `${SUBNET}.31`, port: 8080, check: "enabled" });
      await tx.createServer(BACKEND, { name: "web2", address: `${SUBNET}.32`, port: 8080, check: "enabled" });
    });
    expect(out.reloadId).toMatch(/^\d{4}-\d{2}-\d{2}-\d+$/);
    expect((await c.backends()).map((b) => b.name)).toContain(BACKEND);
    expect((await c.servers(BACKEND)).map((s) => s.name)).toEqual(["web1", "web2"]);
    const running = await c.listRuntimeServers(BACKEND);
    expect(running.map((s) => s.name).sort()).toEqual(["web1", "web2"]);
    expect((await c.nativeStats()).stats.some((s) => s.type === "backend" && s.name === BACKEND)).toBe(true);
    // The second node is untouched by a change to the first.
    expect((await lb2().backends()).map((b) => b.name)).not.toContain(BACKEND);
  }, STEP_MS);

  it("refuses an invalid configuration at commit: 400, nothing applied, no transaction left behind", async () => {
    const c = lb1();
    const versionBefore = await c.configVersion();
    const before = await c.rawConfig();
    const err = await c
      .transaction(async (tx) => {
        await tx.createBackendSwitchingRule("http-in", 0, { cond: "if", cond_test: `{ hdr(host) -i nosuch.lbclient.test }`, name: "does_not_exist" });
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataplaneError);
    expect((err as DataplaneError).status).toBe(400);
    expect((err as DataplaneError).message).toMatch(/does_not_exist|validation/);
    expect(await c.configVersion()).toBe(versionBefore);
    expect(await c.rawConfig()).toBe(before);
    expect((await c.listTransactions()).filter((t) => t.status !== "success")).toEqual([]);
  }, STEP_MS);

  it("a reload that fails marks the node degraded, and the next change resyncs it first", async () => {
    const store = memoryStore();
    const c = new DataplaneClient(connection("lb1"), store);
    // A bind on an address the node does not own (TEST-NET-1): validation passes, the reload cannot bind it. (A second bind
    // on port 80 is accepted: HAProxy sets SO_REUSEPORT, so the reload succeeds.)
    const err = await c
      .transaction(async (tx) => {
        await tx.createFrontend({ name: CONFLICT_FRONTEND, default_backend: BACKEND });
        await tx.createBind(CONFLICT_FRONTEND, { name: "conflict", address: "192.0.2.1", port: 8443 });
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReloadFailedError);
    expect(store.reason).toMatch(/^Reload \S+ failed:/);
    expect(store.reason).toMatch(/bind|Address|socket|cannot/i);
    // The API's model now lists the frontend; the file does not (docs/load-balancers-trial.md, b).
    expect((await c.frontends()).map((f) => f.name)).toContain(CONFLICT_FRONTEND);
    expect(await c.rawConfig()).not.toContain(CONFLICT_FRONTEND);

    // The next change: resync from the node's own file first, then the change applies.
    await c.transaction(async (tx) => {
      await tx.replaceBackend(BACKEND, { name: BACKEND, balance: { algorithm: "leastconn" } });
    });
    expect(store.reason).toBe("");
    expect((await c.frontends()).map((f) => f.name)).not.toContain(CONFLICT_FRONTEND);
    expect((await c.backends()).find((b) => b.name === BACKEND)!.balance).toEqual({ algorithm: "leastconn" });
    await c.transaction(async (tx) => {
      await tx.replaceBackend(BACKEND, { name: BACKEND, balance: { algorithm: "roundrobin" } });
    });
  }, STEP_MS);

  it("stores a map, uses it in a rule, and changes its runtime entries without a reload", async () => {
    const c = lb1();
    await c.createStorageMap(MAP, "tok-0 seed-0\n", "harness map");
    const loaded = await c.transaction(async (tx) => {
      await tx.replaceHttpRequestRules("http-in", [...originalRules.filter((r) => !String(r.cond_test ?? "").includes(MAP)), mapRule()]);
    });
    expect(loaded.reloadId).toBeTruthy();
    expect((await c.listStorageMaps()).map((m) => m.storage_name)).toContain(MAP);
    expect((await c.listRuntimeMaps()).map((m) => m.storage_name)).toContain(MAP);

    await c.addRuntimeMapEntry(MAP, "tok-1", "tok-1.auth");
    await expect(c.addRuntimeMapEntry(MAP, "tok-1", "again")).rejects.toMatchObject({ status: 409 });
    expect(await c.getRuntimeMapEntry(MAP, "tok-1")).toMatchObject({ key: "tok-1", value: "tok-1.auth" });
    await c.putRuntimeMapEntry(MAP, "tok-1", "tok-1.changed");
    expect((await c.listRuntimeMapEntries(MAP)).find((e) => e.key === "tok-1")!.value).toBe("tok-1.changed");
    await c.deleteRuntimeMapEntry(MAP, "tok-1");
    expect((await c.listRuntimeMapEntries(MAP)).map((e) => e.key)).not.toContain("tok-1");

    const replaced = await c.replaceStorageMap(MAP, "tok-0 seed-0\ntok-2 tok-2.auth\n");
    expect(replaced.id).toMatch(/^\d{4}-\d{2}-\d{2}-\d+$/);
    expect(await c.rawConfig()).toContain(MAP);
  }, STEP_MS);

  it("stores a certificate under the name the node chooses, replaces it live and deletes it", async () => {
    const c = lb1();
    const pem = selfSignedPem(dir, "first");
    const stored = await c.createCertificate("lbclient-first.test.pem", pem);
    expect(stored.storage_name).toMatch(/lbclient/);
    expect((await c.listCertificates()).map((x) => x.storage_name)).toContain(stored.storage_name);
    expect(await c.reload()).toBeTruthy();

    await c.replaceCertificate(stored.storage_name, selfSignedPem(dir, "second"));
    expect((await c.listCertificates()).find((x) => x.storage_name === stored.storage_name)).toBeDefined();

    const removed = await c.deleteCertificate(stored.storage_name);
    expect(removed.id).toBeTruthy();
    expect((await c.listCertificates()).map((x) => x.storage_name)).not.toContain(stored.storage_name);
  }, STEP_MS);

  it("drains a server and brings it back, and the change is visible to the status reads", async () => {
    const c = lb1();
    await c.setServerAdminState(BACKEND, "web2", "drain");
    expect((await c.listRuntimeServers(BACKEND)).find((s) => s.name === "web2")!.admin_state).toBe("drain");
    await c.setServerAdminState(BACKEND, "web2", "maint");
    expect((await c.listRuntimeServers(BACKEND)).find((s) => s.name === "web2")!.admin_state).toBe("maint");
    await c.setServerAdminState(BACKEND, "web2", "ready");
    expect((await c.listRuntimeServers(BACKEND)).find((s) => s.name === "web2")!.admin_state).toBe("ready");
  }, STEP_MS);

  it("lists the reloads the node still keeps", async () => {
    const list: DpReload[] = await lb1().listReloads();
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((r) => typeof r.id === "string")).toBe(true);
  }, STEP_MS);

  it("keeps the other node's configuration untouched by everything above", async () => {
    expect(await lb2().rawConfig()).not.toContain(BACKEND);
    expect(await lb2().rawConfig()).not.toContain(MAP);
  }, STEP_MS);
});
