import { describe, expect, it } from "vitest";
import type { NodeConnection, NodeRequestOptions, NodeResponse } from "../src/load-balancers/net/pinned";
import { DataplaneClient, type NodeStateStore, type NodeTransport } from "../src/load-balancers/dataplane/dataplane-client";
import { DataplaneError, ReloadFailedError } from "../src/load-balancers/dataplane/errors";
import { fixtureBody } from "./load-balancers-fixture";

/**
 * The Data Plane client (docs/load-balancers.md, docs/load-balancers-trial.md) against a fake node: a list of request
 * handlers, the transaction and reload behaviour the trial observed, and captured answers where there are some. The real
 * node is exercised by test/load-balancers-dataplane.harness.test.ts (LB_HARNESS=1).
 */

const SECRET = "s3cret-pass";
const connection: NodeConnection = {
  nodeId: "node-1",
  apiUrl: "https://10.0.0.11:5555",
  username: "admin",
  password: SECRET,
  tlsFingerprint: "AA:".repeat(31) + "AA",
};

interface Call {
  method: string;
  path: string;
  body?: unknown;
  text?: string;
  multipart?: NodeRequestOptions["multipart"];
}

interface FakeReload {
  id: string;
  reload_timestamp: number;
  response: string;
  status: "succeeded" | "failed";
}

type Respond = (call: Call) => NodeResponse;
const json = (status: number, value: unknown, headers: Record<string, string> = {}): NodeResponse => ({
  status,
  contentType: "application/json",
  headers,
  text: JSON.stringify(value),
});
const empty = (status: number, headers: Record<string, string> = {}): NodeResponse => ({ status, contentType: null, headers, text: "" });

/** A node that answers from handlers (the first match wins; later `on` calls take priority) and keeps a list of reloads. */
class FakeNode {
  readonly calls: Call[] = [];
  readonly reloads: FakeReload[] = [];
  version = 1;
  private seq = 0;
  private readonly handlers: { method: string; path: RegExp; respond: Respond }[] = [];

  constructor() {
    this.on("GET", /\/configuration\/version$/, () => json(200, this.version));
    this.on("GET", /\/reloads$/, () => json(200, this.reloads.map((r) => ({ id: r.id, reload_timestamp: r.reload_timestamp, response: r.response }))));
    this.on("GET", /\/reloads\/([^/?]+)$/, (call) => {
      const id = decodeURIComponent(/\/reloads\/([^/?]+)$/.exec(call.path)![1]!);
      const reload = this.reloads.find((r) => r.id === id);
      return reload ? json(200, reload) : json(404, { code: 404, message: "no such reload" });
    });
    this.on("POST", /\/transactions\?version=(\d+)$/, (call) => {
      const asked = Number(/version=(\d+)$/.exec(call.path)![1]);
      if (asked !== this.version) return json(409, { code: 409, message: `version mismatch: version in configuration file is ${this.version}, given version is ${asked}` });
      return json(201, { _version: this.version, id: "t1", status: "in_progress" });
    });
    this.on("PUT", /\/transactions\/t1$/, () => {
      this.version += 1;
      this.newReload();
      return json(202, { _version: this.version, id: "t1", status: "success" });
    });
    this.on("DELETE", /\/transactions\/t1$/, () => empty(204));
    this.on("POST", /\/configuration\/[^?]*\?transaction_id=t1$/, () => empty(202));
    this.on("PUT", /\/configuration\/[^?]*\?transaction_id=t1$/, () => empty(202));
    this.on("DELETE", /\/configuration\/[^?]*\?transaction_id=t1$/, () => empty(202));
  }

  /** Adds a reload the node reports from now on, and returns its id. */
  newReload(status: "succeeded" | "failed" = "succeeded", response = "[NOTICE] reloaded"): string {
    this.seq += 1;
    const id = `r${this.seq}`;
    this.reloads.push({ id, reload_timestamp: 1000 + this.seq, response, status });
    return id;
  }

  /** Takes priority over earlier handlers. */
  on(method: string, path: RegExp, respond: Respond): void {
    this.handlers.unshift({ method, path, respond });
  }

  readonly transport: NodeTransport = async (_node, method, path, options) => {
    const call: Call = { method, path, body: options?.body, text: options?.text?.body, multipart: options?.multipart };
    this.calls.push(call);
    const handler = this.handlers.find((h) => h.method === method && h.path.test(path));
    if (!handler) return json(599, { code: 599, message: `no fake handler for ${method} ${path}` });
    return handler.respond(call);
  };

  pathsOf(method: string): string[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.path);
  }
}

function store(initial = ""): NodeStateStore & { reason: string } {
  const state = {
    reason: initial,
    degradedReason: async () => state.reason,
    setDegraded: async (reason: string) => {
      state.reason = reason;
    },
  };
  return state;
}

function client(node: FakeNode, degraded = ""): { client: DataplaneClient; store: ReturnType<typeof store> } {
  const s = store(degraded);
  return { client: new DataplaneClient(connection, s, node.transport), store: s };
}

describe("reading the node", () => {
  it("reads the API and HAProxy versions, the configuration version and the configuration text", async () => {
    const node = new FakeNode();
    node.on("GET", /\/v3\/info$/, () => ({ status: 200, contentType: "application/json", headers: {}, text: fixtureBody("info/info.json") }));
    node.on("GET", /\/runtime\/info$/, () => ({ status: 200, contentType: "application/json", headers: {}, text: fixtureBody("info/haproxy-runtime-info.json") }));
    node.on("GET", /\/configuration\/raw$/, () => ({ status: 200, contentType: "application/json", headers: {}, text: fixtureBody("config/raw-get-after-one-change.json") }));
    const { client: c } = client(node);
    expect(await c.apiInfo()).toEqual({ version: "v3.2.21 b1330f53" });
    expect((await c.runtimeInfo()).version).toBe("3.2.25-0ubuntu0.26.04.2");
    expect(await c.configVersion()).toBe(1);
    expect(await c.rawConfig()).toContain("backend trial_test");
  });

  it("reads the configuration text from Data Plane API 3.4, which answers text/plain", async () => {
    const text = "global\n  master-worker\n";
    const node = new FakeNode();
    node.on("GET", /\/configuration\/raw$/, () => ({ status: 200, contentType: "text/plain", headers: {}, text }));
    const { client: c } = client(node);
    expect(await c.rawConfig()).toBe(text);
  });

  it("reads a null list (Data Plane API 3.4, nothing there) as an empty one", async () => {
    const node = new FakeNode();
    node.on("GET", /\/http_request_rules$/, () => json(200, null));
    const { client: c } = client(node);
    expect(await c.httpRequestRules("http-in")).toEqual([]);
  });

  it("sends the password only as basic auth, to the node's own path, and never in an error", async () => {
    const node = new FakeNode();
    node.on("GET", /\/v3\/info$/, () => json(401, { code: 401, message: `unauthorized for admin with ${SECRET}` }));
    const { client: c } = client(node);
    const err = await c.apiInfo().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataplaneError);
    expect((err as DataplaneError).status).toBe(401);
    expect((err as DataplaneError).message).not.toContain(SECRET);
    expect((err as DataplaneError).message).toContain("[hidden]");
  });

  it("reports an answer that is not JSON as an error, not as a value", async () => {
    const node = new FakeNode();
    node.on("GET", /\/v3\/health$/, () => ({ status: 200, contentType: "text/html", headers: {}, text: "<html>" }));
    const { client: c } = client(node);
    await expect(c.health()).rejects.toBeInstanceOf(DataplaneError);
  });

  it("keeps a node's API code when it gives one", async () => {
    const node = new FakeNode();
    node.on("GET", /\/configuration\/frontends$/, () => json(422, { code: 602, message: "name in body is required" }));
    const { client: c } = client(node);
    const err = await c.frontends().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, code: 602, message: "name in body is required" });
  });
});

describe("transactions", () => {
  it("opens at the current version, applies, commits and waits for the reload the commit started", async () => {
    const node = new FakeNode();
    const { client: c, store: s } = client(node);
    const out = await c.transaction(async (tx) => {
      await tx.createBackend({ name: "trial_client", balance: { algorithm: "roundrobin" } });
      return "done";
    });
    expect(out).toEqual({ result: "done", reloadId: "r1" });
    expect(node.calls.map((x) => `${x.method} ${x.path.split("?")[0]}`)).toEqual([
      "GET /v3/services/haproxy/configuration/version",
      "POST /v3/services/haproxy/transactions",
      "POST /v3/services/haproxy/configuration/backends",
      "GET /v3/services/haproxy/reloads",
      "GET /v3/services/haproxy/runtime/info",
      "PUT /v3/services/haproxy/transactions/t1",
      "GET /v3/services/haproxy/reloads",
      "GET /v3/services/haproxy/reloads/r1",
    ]);
    expect(node.calls.find((x) => x.method === "POST" && x.path.includes("/backends"))!.path).toBe(
      "/v3/services/haproxy/configuration/backends?transaction_id=t1",
    );
    expect(node.calls.find((x) => x.method === "POST" && x.path.includes("/backends"))!.body).toEqual({
      name: "trial_client",
      balance: { algorithm: "roundrobin" },
    });
    expect(node.pathsOf("DELETE")).toEqual([]);
    expect(s.reason).toBe("");
  });

  it("deletes the transaction and never commits when an operation is refused", async () => {
    const node = new FakeNode();
    node.on("POST", /\/configuration\/backends\?transaction_id=t1$/, () => json(422, { code: 602, message: "name in body is required" }));
    const { client: c } = client(node);
    const err = await c
      .transaction(async (tx) => {
        await tx.createBackend({ name: "" });
      })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, code: 602 });
    expect(node.pathsOf("PUT").filter((p) => p.includes("/transactions/"))).toEqual([]);
    expect(node.pathsOf("DELETE")).toEqual(["/v3/services/haproxy/transactions/t1"]);
  });

  it("never commits when the callback swallows a refused operation", async () => {
    const node = new FakeNode();
    node.on("POST", /\/configuration\/frontends\/http-in\/http_request_rules\/0\?transaction_id=t1$/, () => json(400, { code: 400, message: "bad rule" }));
    const { client: c } = client(node);
    const err = await c
      .transaction(async (tx) => {
        await tx.createHttpRequestRule("http-in", 0, { type: "return", cond: "if", cond_test: "{ x }" }).catch(() => undefined);
        await tx.createBackend({ name: "later" }).catch(() => undefined);
        return "ignored";
      })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, message: "bad rule" });
    expect(node.pathsOf("PUT").filter((p) => p.includes("/transactions/"))).toEqual([]);
    expect(node.pathsOf("DELETE")).toEqual(["/v3/services/haproxy/transactions/t1"]);
  });

  it("deletes the transaction when the commit fails validation, and reports the validation error", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/transactions\/t1$/, () => json(400, { code: 400, message: "validation error: exit status 1: unable to find required use_backend: 'nosuch'" }));
    const { client: c, store: s } = client(node);
    const err = await c.transaction(async () => undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataplaneError);
    expect((err as DataplaneError).status).toBe(400);
    expect((err as DataplaneError).message).toContain("validation error");
    expect(node.pathsOf("DELETE")).toEqual(["/v3/services/haproxy/transactions/t1"]);
    expect(s.reason).toBe("");
  });

  it("uses the reload id the commit names, when it names one", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      const id = node.newReload();
      return json(202, { id: "t1", status: "success" }, { "reload-id": id });
    });
    const { client: c } = client(node);
    expect((await c.transaction(async () => undefined)).reloadId).toBe("r1");
  });

  it("finds a reload whose id was already listed, when its entry changed (a reload that joined a queued one)", async () => {
    const node = new FakeNode();
    const first = node.newReload();
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      const old = node.reloads.find((r) => r.id === first)!;
      old.reload_timestamp += 5;
      return json(202, { id: "t1", status: "success" });
    });
    const { client: c, store: s } = client(node);
    expect((await c.transaction(async () => undefined)).reloadId).toBe(first);
    expect(s.reason).toBe("");
  });

  it("does not mark the node degraded when no reload is listed but the HAProxy process is a new one", async () => {
    const node = new FakeNode();
    let pid = 100;
    node.on("GET", /\/runtime\/info$/, () => json(200, { info: { pid, uptime: 5000 } }));
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      pid = 101; // reloaded, and the list never shows it
      return json(202, { id: "t1", status: "success" });
    });
    const s = store();
    const c = new DataplaneClient(connection, s, node.transport, { commitReportWaitMs: 2000, processCheckAfterMs: 0 });
    const out = await c.transaction(async () => undefined);
    expect(out.reloadId).toBe("");
    expect(s.reason).toBe("");
    expect(node.calls.some((x) => x.path.includes("/reloads/"))).toBe(false);
  });

  it("also takes a shorter uptime as proof of a reload", async () => {
    const node = new FakeNode();
    let uptime = 5000;
    node.on("GET", /\/runtime\/info$/, () => json(200, { info: { uptime } }));
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      uptime = 2;
      return json(202, { id: "t1", status: "success" });
    });
    const c = new DataplaneClient(connection, store(), node.transport, { commitReportWaitMs: 2000, processCheckAfterMs: 0 });
    expect((await c.transaction(async () => undefined)).reloadId).toBe("");
  });

  it("marks the node degraded when no reload is listed and the process did not change", async () => {
    const node = new FakeNode();
    node.on("GET", /\/runtime\/info$/, () => json(200, { info: { pid: 100, uptime: 5000 } }));
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      return json(202, { id: "t1", status: "success" });
    });
    const s = store();
    const c = new DataplaneClient(connection, s, node.transport, { commitReportWaitMs: 600, processCheckAfterMs: 0 });
    const err = await c.transaction(async () => undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReloadFailedError);
    expect(s.reason).toMatch(/no reload appeared/);
  });

  it("marks the node degraded on a failed reload, throws ReloadFailedError, and keeps the password out of it", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/transactions\/t1$/, () => {
      node.version += 1;
      node.newReload("failed", `[ALERT] (1) : config : cannot bind socket with ${SECRET} in the log line`);
      return json(202, { _version: node.version, id: "t1", status: "success" });
    });
    const { client: c, store: s } = client(node);
    const err = await c.transaction(async (tx) => tx.createBackend({ name: "x" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReloadFailedError);
    expect((err as ReloadFailedError).reloadId).toBe("r1");
    expect((err as ReloadFailedError).message).toContain("cannot bind socket");
    expect((err as ReloadFailedError).message).not.toContain(SECRET);
    expect(s.reason.startsWith("Reload r1 failed: [ALERT]")).toBe(true);
    expect(s.reason).not.toContain(SECRET);
  });

  it("resyncs a degraded node from its own file before it opens any transaction", async () => {
    const node = new FakeNode();
    const { client: c, store: s } = client(node, "Reload r0 failed: [ALERT] bind conflict");
    node.on("GET", /\/configuration\/raw$/, () => json(200, "global\n  maxconn 2000\n"));
    node.on("POST", /\/configuration\/raw\?version=1$/, () => {
      const id = node.newReload();
      return empty(202, { "reload-id": id, "configuration-version": "2" });
    });
    await c.transaction(async () => undefined);
    const order = node.calls.map((x) => `${x.method} ${x.path.split("?")[0]}`);
    const resyncAt = order.indexOf("POST /v3/services/haproxy/configuration/raw");
    const openAt = order.indexOf("POST /v3/services/haproxy/transactions");
    expect(resyncAt).toBeGreaterThan(-1);
    expect(resyncAt).toBeLessThan(openAt);
    const raw = node.calls.find((x) => x.method === "POST" && x.path.includes("/configuration/raw"))!;
    expect(raw.text).toBe("global\n  maxconn 2000\n");
    expect(s.reason).toBe("");
  });

  it("keeps a node degraded when its resync reload fails", async () => {
    const node = new FakeNode();
    const { client: c, store: s } = client(node, "Reload r0 failed: earlier");
    node.on("GET", /\/configuration\/raw$/, () => json(200, "global\n"));
    node.on("POST", /\/configuration\/raw\?version=1$/, () => {
      const id = node.newReload("failed", "[ALERT] still bad");
      return empty(202, { "reload-id": id });
    });
    await expect(c.transaction(async () => undefined)).rejects.toBeInstanceOf(ReloadFailedError);
    expect(s.reason).toContain("still bad");
    expect(node.pathsOf("POST").some((p) => p.includes("/transactions?"))).toBe(false);
  });

  it("reload() is an empty transaction whose reload id it returns", async () => {
    const node = new FakeNode();
    const { client: c } = client(node);
    expect(await c.reload()).toBe("r1");
  });
});

describe("storage and runtime", () => {
  it("creates a certificate and returns the name the node stored, not the one asked for", async () => {
    const node = new FakeNode();
    node.on("POST", /\/storage\/ssl_certificates$/, () => json(201, { storage_name: "http01_lbtrial_test.pem", file: "/etc/haproxy/ssl/http01_lbtrial_test.pem" }));
    const { client: c } = client(node);
    const stored = await c.createCertificate("http01.lbtrial.test.pem", "-----BEGIN CERTIFICATE-----\n");
    expect(stored.storage_name).toBe("http01_lbtrial_test.pem");
    const sent = node.calls.find((x) => x.method === "POST")!;
    expect(sent.multipart?.fields).toEqual({ storage_name: "http01.lbtrial.test.pem" });
    expect(sent.multipart?.files[0]).toMatchObject({ field: "file_upload", filename: "http01.lbtrial.test.pem" });
  });

  it("replaces a map's content and waits for the reload named in the answer", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/storage\/maps\/acme\.map$/, () => {
      const id = node.newReload();
      return empty(202, { "reload-id": id });
    });
    const { client: c } = client(node);
    const outcome = await c.replaceStorageMap("acme.map", "tok-1 tok-1.keyauth\n");
    expect(outcome.id).toBe("r1");
    expect(node.calls.find((x) => x.method === "PUT")!.text).toBe("tok-1 tok-1.keyauth\n");
  });

  it("replaces a certificate live and deletes one with a reload", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/storage\/ssl_certificates\/a\.pem$/, () => empty(200));
    node.on("DELETE", /\/storage\/ssl_certificates\/a\.pem$/, () => {
      const id = node.newReload();
      return empty(202, { "reload-id": id });
    });
    const { client: c } = client(node);
    await c.replaceCertificate("a.pem", "pem text");
    expect(await c.deleteCertificate("a.pem")).toMatchObject({ id: "r1" });
  });

  it("adds, replaces, reads and deletes runtime map entries by key", async () => {
    const node = new FakeNode();
    node.on("POST", /\/runtime\/maps\/acme\.map\/entries$/, () => empty(409));
    node.on("PUT", /\/runtime\/maps\/acme\.map\/entries\/tok-1$/, () => json(200, { key: "tok-1", value: "v2" }));
    node.on("DELETE", /\/runtime\/maps\/acme\.map\/entries\/tok-1$/, () => empty(204));
    const { client: c } = client(node);
    await expect(c.addRuntimeMapEntry("acme.map", "tok-1", "v1")).rejects.toMatchObject({ status: 409 });
    await c.putRuntimeMapEntry("acme.map", "tok-1", "v2");
    await c.deleteRuntimeMapEntry("acme.map", "tok-1");
    expect(node.pathsOf("PUT")).toEqual(["/v3/services/haproxy/runtime/maps/acme.map/entries/tok-1"]);
  });

  it("sets a server to drain, maint or ready by name", async () => {
    const node = new FakeNode();
    node.on("PUT", /\/runtime\/backends\/web_default\/servers\/web2$/, () => json(200, { name: "web2", admin_state: "drain" }));
    const { client: c } = client(node);
    await c.setServerAdminState("web_default", "web2", "drain");
    expect(node.calls.find((x) => x.method === "PUT")!.body).toEqual({ name: "web2", admin_state: "drain" });
  });

  it("encodes names in the path, so a name cannot add a path segment", async () => {
    const node = new FakeNode();
    node.on("GET", /\/runtime\/backends\/.+\/servers$/, () => json(200, []));
    const { client: c } = client(node);
    await c.listRuntimeServers("a/b");
    expect(node.pathsOf("GET")).toEqual(["/v3/services/haproxy/runtime/backends/a%2Fb/servers"]);
  });
});

describe("the configuration boundary", () => {
  it("refuses a generic change outside the configuration", async () => {
    const node = new FakeNode();
    const { client: c } = client(node);
    await expect(
      c.transaction(async (tx) => {
        await tx.send("POST", "/v3/services/haproxy/runtime/maps", {});
      }),
    ).rejects.toThrow(/under the configuration/);
  });
});
