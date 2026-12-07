import { nodeRequest, type NodeConnection, type NodeMultipartFile, type NodeRequestOptions, type NodeResponse } from "../net/pinned";
import { DataplaneError, ReloadFailedError, redactSecrets } from "./errors";
import type {
  DpBackend,
  DpBind,
  DpFrontend,
  DpHttpRule,
  DpMapEntry,
  DpNamed,
  DpNativeStats,
  DpReload,
  DpRuntimeMap,
  DpRuntimeServer,
  DpServer,
  DpServerAdminState,
  DpStorageFile,
  DpSwitchingRule,
  ReloadOutcome,
  TransactionResult,
} from "./types";

/**
 * The HAProxy Data Plane API of one node (docs/load-balancers.md, docs/load-balancers-trial.md). Every request goes through
 * `nodeRequest` (the pinned certificate, basic auth, the outbound guard); `transport` exists so tests can answer from
 * fixtures and is `nodeRequest` everywhere else.
 *
 * What the callers rely on:
 *  - A non-2xx answer is a `DataplaneError`. Its message never carries the password.
 *  - `transaction(fn)` runs the operations in one transaction at the current version, then commits and waits for the reload
 *    the commit started. Any error (an operation refused, a validation error, a reload that fails) deletes the transaction;
 *    a transaction with a refused operation is never committed, even when `fn` caught that error.
 *  - A failed reload throws `ReloadFailedError` and marks the node degraded (the store). A degraded node is resynced from its
 *    own raw file (`resyncRaw`) inside `transaction()`, before any new transaction is opened.
 *  - Transactions on one node run one at a time within this process (a second commit would answer 406).
 */

export type NodeTransport = (node: NodeConnection, method: string, path: string, options?: NodeRequestOptions) => Promise<NodeResponse>;

/** Where the degraded state of a node is kept: the database in production (lb_nodes.degraded), memory in tests. */
export interface NodeStateStore {
  /** "" when the node is healthy, else the reason it must be resynced. */
  degradedReason(): Promise<string>;
  setDegraded(reason: string): Promise<void>;
}

const SERVICES = "/v3/services/haproxy";
const CONFIG = `${SERVICES}/configuration`;
const RELOAD_POLL_MS = 500;
const RELOAD_WAIT_MS = 60_000;
const COMMIT_REPORT_WAIT_MS = 30_000;
/** How long after the commit the running process is compared with the one seen before it (see `findCommitReload`). */
const PROCESS_CHECK_AFTER_MS = 3_000;
const MESSAGE_LIMIT = 300;

const enc = (value: string): string => encodeURIComponent(value);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One transaction at a time per node within this process (see the class comment). */
const queues = new Map<string, Promise<void>>();
function serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

interface ReloadSnapshot {
  seen: Map<string, { timestamp: number; status: string }>;
  newest: number;
  process: { pid: number | null; uptime: number | null } | null;
}

export class DataplaneClient {
  constructor(
    private readonly node: NodeConnection,
    private readonly store: NodeStateStore,
    private readonly transport: NodeTransport = nodeRequest,
    /** Waits, in milliseconds. Tests shorten them; production uses the defaults. */
    private readonly timing: { commitReportWaitMs: number; processCheckAfterMs: number } = { commitReportWaitMs: COMMIT_REPORT_WAIT_MS, processCheckAfterMs: PROCESS_CHECK_AFTER_MS },
  ) {}

  get nodeId(): string {
    return this.node.nodeId;
  }

  // ---- plumbing -----------------------------------------------------------------------------------------------------

  /** One request. Any HTTP status comes back as it was sent. */
  private send(method: string, path: string, options?: NodeRequestOptions): Promise<NodeResponse> {
    return this.transport(this.node, method, path, options);
  }

  /** One request that must answer 2xx. */
  private async ok(method: string, path: string, options?: NodeRequestOptions): Promise<NodeResponse> {
    const res = await this.send(method, path, options);
    if (res.status < 200 || res.status > 299) throw this.errorFrom(res);
    return res;
  }

  private async json<T>(method: string, path: string, options?: NodeRequestOptions): Promise<T> {
    return this.parse<T>(await this.ok(method, path, options));
  }

  /** A list. Data Plane API 3.4 answers `null` instead of `[]` for some empty ones (a frontend with no rules). */
  private async list<T>(path: string): Promise<T[]> {
    const body = await this.json<unknown>("GET", path);
    if (body === null) return [];
    if (!Array.isArray(body)) throw new DataplaneError(200, null, "The node's answer is not a list.");
    return body as T[];
  }

  private parse<T>(res: NodeResponse): T {
    try {
      return JSON.parse(res.text) as T;
    } catch {
      throw new DataplaneError(res.status, null, "The node answered with something other than JSON.");
    }
  }

  private errorFrom(res: NodeResponse): DataplaneError {
    let code: number | null = null;
    let message = `The node answered HTTP ${res.status}.`;
    try {
      const body = JSON.parse(res.text) as { code?: unknown; message?: unknown } | null;
      if (body && typeof body.code === "number") code = body.code;
      if (body && typeof body.message === "string" && body.message !== "") message = body.message;
    } catch {
      // Not JSON: the generic message stands.
    }
    return new DataplaneError(res.status, code, this.clean(message));
  }

  /** Removes the password from any text that leaves this client. */
  private clean(text: string): string {
    return redactSecrets(text, [this.node.password]);
  }

  private reloadIdFrom(res: NodeResponse): string {
    const id = res.headers["reload-id"];
    if (!id) throw new DataplaneError(res.status, null, "The node did not report a reload for this change.");
    return id;
  }

  // ---- node and version --------------------------------------------------------------------------------------------

  /** `GET /v3/info`: the Data Plane API's version (for example "v3.2.21 b1330f53"). Needs credentials. */
  async apiInfo(): Promise<{ version: string }> {
    const body = await this.json<{ api?: { version?: unknown } } | null>("GET", "/v3/info");
    const version = body?.api?.version;
    if (typeof version !== "string") throw new DataplaneError(200, null, "The node's answer has no Data Plane API version.");
    return { version };
  }

  /** `GET runtime/info`: HAProxy's version (for example "3.2.25-0ubuntu0.26.04.2"). Reads the runtime socket. */
  async runtimeInfo(): Promise<{ version: string }> {
    const body = await this.json<{ info?: { version?: unknown } } | null>("GET", `${SERVICES}/runtime/info`);
    const version = body?.info?.version;
    if (typeof version !== "string") throw new DataplaneError(200, null, "The node's answer has no HAProxy version.");
    return { version };
  }

  /** `GET /v3/health`: `haproxy` is "up" when the node's status command succeeds. */
  async health(): Promise<{ haproxy: string }> {
    const body = await this.json<{ haproxy?: unknown } | null>("GET", "/v3/health");
    return { haproxy: typeof body?.haproxy === "string" ? body.haproxy : "unknown" };
  }

  /** The configuration version the API counts (it moves on every change, and on a failed reload too). */
  async configVersion(): Promise<number> {
    const version = await this.json<unknown>("GET", `${CONFIG}/version`);
    if (typeof version !== "number") throw new DataplaneError(200, null, "The node's answer has no configuration version.");
    return version;
  }

  /**
   * `haproxy.cfg` as the API holds it, as text. Secrets are in it: callers that show it must redact it.
   * Data Plane API 3.2 answers with a JSON string, 3.4 with the file itself as text/plain.
   */
  async rawConfig(): Promise<string> {
    const res = await this.ok("GET", `${CONFIG}/raw`);
    const plain = /^text\/plain\b/i.test(res.contentType ?? "");
    const text = plain ? res.text : this.parse<unknown>(res);
    if (typeof text !== "string") throw new DataplaneError(200, null, "The node's answer is not the configuration text.");
    return text;
  }

  // ---- structured reads (the API's model, committed state) ---------------------------------------------------------

  /** The `global` section. */
  global(): Promise<Record<string, unknown>> {
    return this.json<Record<string, unknown>>("GET", `${CONFIG}/global`);
  }

  defaults(): Promise<DpNamed[]> {
    return this.list<DpNamed>(`${CONFIG}/defaults`);
  }

  frontends(): Promise<DpFrontend[]> {
    return this.list<DpFrontend>(`${CONFIG}/frontends`);
  }

  backends(): Promise<DpBackend[]> {
    return this.list<DpBackend>(`${CONFIG}/backends`);
  }

  servers(backend: string): Promise<DpServer[]> {
    return this.list<DpServer>(`${CONFIG}/backends/${enc(backend)}/servers`);
  }

  binds(frontend: string): Promise<DpBind[]> {
    return this.list<DpBind>(`${CONFIG}/frontends/${enc(frontend)}/binds`);
  }

  httpRequestRules(frontend: string): Promise<DpHttpRule[]> {
    return this.list<DpHttpRule>(`${CONFIG}/frontends/${enc(frontend)}/http_request_rules`);
  }

  backendSwitchingRules(frontend: string): Promise<DpSwitchingRule[]> {
    return this.list<DpSwitchingRule>(`${CONFIG}/frontends/${enc(frontend)}/backend_switching_rules`);
  }

  /** The named ACLs of a frontend: `criterion` and `value` as the API has them (the `-i` flag is part of `value`). */
  frontendAcls(frontend: string): Promise<{ acl_name: string; criterion: string; value: string }[]> {
    return this.list<{ acl_name: string; criterion: string; value: string }>(`${CONFIG}/frontends/${enc(frontend)}/acls`);
  }

  // ---- reloads -----------------------------------------------------------------------------------------------------

  /** The reloads the API still lists. It keeps every failure and only the newest success, so keep your own record. */
  listReloads(): Promise<DpReload[]> {
    return this.list<DpReload>(`${SERVICES}/reloads`);
  }

  reloadStatus(id: string): Promise<DpReload> {
    return this.json<DpReload>("GET", `${SERVICES}/reloads/${enc(id)}`);
  }

  /** Polls a reload until it finishes. A failure marks the node degraded and throws `ReloadFailedError`. */
  async awaitReload(id: string): Promise<ReloadOutcome> {
    const deadline = Date.now() + RELOAD_WAIT_MS;
    for (;;) {
      const reload = await this.reloadStatus(id);
      if (reload.status === "succeeded") return { id, response: this.clean(reload.response ?? "") };
      if (reload.status === "failed") return this.reloadFailed(id, reload.response ?? "", "the reload failed");
      if (Date.now() > deadline) return this.reloadFailed(id, reload.response ?? "", "the reload did not finish in time");
      await sleep(RELOAD_POLL_MS);
    }
  }

  private async reloadFailed(id: string, response: string, why: string): Promise<never> {
    const cleaned = this.clean(response);
    const alert = cleaned.split("\n").find((line) => /\[(ALERT|ERR|EMERG)/.test(line)) ?? cleaned.split("\n").find((line) => line.trim() !== "") ?? "";
    const summary = alert.trim().slice(0, MESSAGE_LIMIT) || why;
    const reason = `Reload ${id} failed: ${summary}`;
    await this.store.setDegraded(reason);
    throw new ReloadFailedError(
      id,
      cleaned,
      `HAProxy did not accept the change (${summary}). The node is marked degraded and is resynced before the next change.`,
    );
  }

  /**
   * Re-posts the node's own `haproxy.cfg` at the current version and waits for the reload. This brings the API's model back
   * in line with the file after a failed reload. Clears the degraded mark when the reload succeeds.
   */
  async resyncRaw(): Promise<ReloadOutcome> {
    const version = await this.configVersion();
    const text = await this.rawConfig();
    const res = await this.ok("POST", `${CONFIG}/raw?version=${version}`, { text: { body: text, contentType: "text/plain" } });
    const outcome = await this.awaitReload(this.reloadIdFrom(res));
    await this.store.setDegraded("");
    return outcome;
  }

  /**
   * Posts the given configuration text at the current version and waits for its reload: the revert of an apply
   * (routing). Unlike `resyncRaw`, it does not clear the degraded mark itself; a failed reload sets it through `awaitReload`.
   */
  async restoreRaw(text: string): Promise<ReloadOutcome> {
    const version = await this.configVersion();
    const res = await this.ok("POST", `${CONFIG}/raw?version=${version}`, { text: { body: text, contentType: "text/plain" } });
    const outcome = await this.awaitReload(this.reloadIdFrom(res));
    await this.store.setDegraded("");
    return outcome;
  }

  /** An empty transaction: a reload with no change. Serves a certificate added to storage (it needs a reload to be used). */
  async reload(): Promise<string> {
    const { reloadId } = await this.transaction(async () => undefined);
    return reloadId;
  }

  // ---- transactions ------------------------------------------------------------------------------------------------

  /**
   * Runs `fn` with a transaction open at the current version, commits it and waits for the reload.
   * A degraded node is resynced first. Any error inside `fn`, any refused operation, a validation error at commit or a
   * failed reload leaves nothing applied: the transaction is deleted, never committed.
   */
  transaction<T>(fn: (tx: DataplaneTransaction) => Promise<T>): Promise<TransactionResult<T>> {
    return serialize(this.node.apiUrl, async () => {
      if ((await this.store.degradedReason()) !== "") await this.resyncRaw();
      const version = await this.configVersion();
      const created = await this.json<{ id?: unknown }>("POST", `${SERVICES}/transactions?version=${version}`);
      if (typeof created.id !== "string") throw new DataplaneError(201, null, "The node did not open a transaction.");
      const id = created.id;

      const tx = new DataplaneTransaction(this, id);
      let result: T;
      try {
        result = await fn(tx);
        if (tx.failure !== null) throw tx.failure;
      } catch (err) {
        await this.abort(id);
        throw err;
      }

      const before = await this.reloadSnapshot();
      const commit = await this.send("PUT", `${SERVICES}/transactions/${enc(id)}`);
      if (commit.status < 200 || commit.status > 299) {
        await this.abort(id);
        throw this.errorFrom(commit);
      }
      // Newer Data Plane API builds name the reload in the commit's answer; older ones do not, and then it is the first one
      // the list shows that was not there before. A node that reloaded without listing it counts when its process is new.
      const reloadId = commit.headers["reload-id"] || (await this.findCommitReload(before));
      if (reloadId) await this.awaitReload(reloadId);
      return { result, reloadId };
    });
  }

  /** The running HAProxy process, as far as the node says (pid and seconds up). Best effort: null when it cannot be read. */
  private async processMark(): Promise<{ pid: number | null; uptime: number | null } | null> {
    try {
      const body = await this.json<{ info?: { pid?: unknown; uptime?: unknown } } | null>("GET", `${SERVICES}/runtime/info`);
      const pid = typeof body?.info?.pid === "number" ? body.info.pid : null;
      const uptime = typeof body?.info?.uptime === "number" ? body.info.uptime : null;
      return pid === null && uptime === null ? null : { pid, uptime };
    } catch {
      return null;
    }
  }

  private async reloadSnapshot(): Promise<ReloadSnapshot> {
    const list = await this.listReloads();
    return {
      seen: new Map(list.map((r) => [r.id, { timestamp: r.reload_timestamp, status: r.status ?? "" }])),
      newest: Math.max(0, ...list.map((r) => r.reload_timestamp)),
      process: await this.processMark(),
    };
  }

  /**
   * The reload the commit started. The list is not enough on its own: the API keeps only the newest success, and a reload that
   * joined one already queued can carry an id the snapshot had (production, 2026-12-02: HAProxy reloaded one second after the
   * commit and the list never showed anything new, so a good node was marked degraded). So an entry counts when it is new,
   * newer, or an old one that changed. When nothing shows, the process itself is asked: a new pid, or less uptime than before,
   * means the reload happened (returns "" then: there is no reload to wait for). Only when that fails too is the node degraded.
   */
  private async findCommitReload(before: ReloadSnapshot): Promise<string> {
    const started = Date.now();
    const deadline = started + this.timing.commitReportWaitMs;
    for (;;) {
      const fresh = (await this.listReloads())
        .filter((r) => {
          const old = before.seen.get(r.id);
          return !old || r.reload_timestamp > before.newest || r.reload_timestamp !== old.timestamp || (r.status ?? "") !== old.status;
        })
        .sort((a, b) => b.reload_timestamp - a.reload_timestamp);
      if (fresh[0]) return fresh[0].id;
      if (Date.now() - started >= this.timing.processCheckAfterMs && (await this.processRestarted(before.process))) return "";
      if (Date.now() > deadline) break;
      await sleep(RELOAD_POLL_MS);
    }
    const message = "The commit was accepted but no reload appeared. The node is marked degraded and is resynced before the next change.";
    await this.store.setDegraded(message);
    throw new ReloadFailedError("", "", message);
  }

  private async processRestarted(was: ReloadSnapshot["process"]): Promise<boolean> {
    if (!was) return false;
    const now = await this.processMark();
    if (!now) return false;
    if (was.pid !== null && now.pid !== null && now.pid !== was.pid) return true;
    return was.uptime !== null && now.uptime !== null && now.uptime < was.uptime;
  }

  /** Transactions the node still holds: failed and outdated ones stay until they are deleted. */
  listTransactions(): Promise<{ id: string; status: string }[]> {
    return this.list<{ id: string; status: string }>(`${SERVICES}/transactions`);
  }

  /** Deletes a transaction. Best effort: an unreachable node expires it on its own. */
  private async abort(id: string): Promise<void> {
    try {
      await this.send("DELETE", `${SERVICES}/transactions/${enc(id)}`);
    } catch {
      // The transaction is never committed; nothing else to undo here.
    }
  }

  /** Used by `DataplaneTransaction`: one change inside an open transaction. `path` must be under the configuration. */
  async changeInTransaction(method: string, path: string, transactionId: string, body?: unknown): Promise<void> {
    if (!path.startsWith(`${CONFIG}/`)) throw new Error("A transaction change must be under the configuration.");
    const sep = path.includes("?") ? "&" : "?";
    const url = `${path}${sep}transaction_id=${enc(transactionId)}`;
    await this.ok(method, url, body === undefined ? undefined : { body });
  }

  // ---- storage (files the node keeps: maps and certificates) -------------------------------------------------------

  listStorageMaps(): Promise<DpStorageFile[]> {
    return this.list<DpStorageFile>(`${SERVICES}/storage/maps`);
  }

  /** Stores a new map file. It is not read until a reload: a rule that uses it needs the file first. */
  async createStorageMap(storageName: string, text: string, description = ""): Promise<DpStorageFile> {
    const files: NodeMultipartFile[] = [{ field: "file_upload", filename: storageName, content: text, contentType: "text/plain" }];
    const res = await this.ok("POST", `${SERVICES}/storage/maps`, { multipart: { fields: { storage_name: storageName, description }, files } });
    return this.parse<DpStorageFile>(res);
  }

  /** Replaces a map file's content. The API reloads, so this waits for that reload. */
  async replaceStorageMap(storageName: string, text: string): Promise<ReloadOutcome> {
    const res = await this.ok("PUT", `${SERVICES}/storage/maps/${enc(storageName)}`, { text: { body: text, contentType: "text/plain" } });
    return this.awaitReload(this.reloadIdFrom(res));
  }

  /** Deletes a map file. It is still used until the reload this starts finishes, so remove the rules that use it first. */
  async deleteStorageMap(storageName: string): Promise<ReloadOutcome> {
    const res = await this.ok("DELETE", `${SERVICES}/storage/maps/${enc(storageName)}`);
    return this.awaitReload(this.reloadIdFrom(res));
  }

  listCertificates(): Promise<DpStorageFile[]> {
    return this.list<DpStorageFile>(`${SERVICES}/storage/ssl_certificates`);
  }

  /**
   * Stores a certificate (PEM: full chain then key). The API may store it under another name than the one asked for: use
   * the returned `storage_name`. It is served only after a reload (`reload()`).
   */
  async createCertificate(requestedName: string, pem: string): Promise<DpStorageFile> {
    const files: NodeMultipartFile[] = [{ field: "file_upload", filename: requestedName, content: pem, contentType: "application/x-pem-file" }];
    const res = await this.ok("POST", `${SERVICES}/storage/ssl_certificates`, { multipart: { fields: { storage_name: requestedName }, files } });
    const stored = this.parse<Partial<DpStorageFile>>(res);
    if (typeof stored.storage_name !== "string") throw new DataplaneError(res.status, null, "The node did not report the stored certificate's name.");
    return stored as DpStorageFile;
  }

  /** Replaces a stored certificate. This is live: no reload is needed (docs/load-balancers-trial.md, g). */
  async replaceCertificate(storageName: string, pem: string): Promise<void> {
    await this.ok("PUT", `${SERVICES}/storage/ssl_certificates/${enc(storageName)}`, { text: { body: pem, contentType: "text/plain" } });
  }

  /** Deletes a stored certificate. The running process keeps serving it until the reload this starts finishes. */
  async deleteCertificate(storageName: string): Promise<ReloadOutcome> {
    const res = await this.ok("DELETE", `${SERVICES}/storage/ssl_certificates/${enc(storageName)}`);
    return this.awaitReload(this.reloadIdFrom(res));
  }

  // ---- runtime (the running process: no reload needed) -------------------------------------------------------------

  listRuntimeMaps(): Promise<DpRuntimeMap[]> {
    return this.list<DpRuntimeMap>(`${SERVICES}/runtime/maps`);
  }

  listRuntimeMapEntries(map: string): Promise<DpMapEntry[]> {
    return this.list<DpMapEntry>(`${SERVICES}/runtime/maps/${enc(map)}/entries`);
  }

  getRuntimeMapEntry(map: string, key: string): Promise<DpMapEntry> {
    return this.json<DpMapEntry>("GET", `${SERVICES}/runtime/maps/${enc(map)}/entries/${enc(key)}`);
  }

  /** 409 from the node when the key is already there. */
  async addRuntimeMapEntry(map: string, key: string, value: string): Promise<void> {
    await this.ok("POST", `${SERVICES}/runtime/maps/${enc(map)}/entries`, { body: { key, value } });
  }

  /** 404 from the node when the key is not there. */
  async putRuntimeMapEntry(map: string, key: string, value: string): Promise<void> {
    await this.ok("PUT", `${SERVICES}/runtime/maps/${enc(map)}/entries/${enc(key)}`, { body: { key, value } });
  }

  /** Keys are used in the path, not the entry id (the id form answers 404). */
  async deleteRuntimeMapEntry(map: string, key: string): Promise<void> {
    await this.ok("DELETE", `${SERVICES}/runtime/maps/${enc(map)}/entries/${enc(key)}`);
  }

  listRuntimeServers(backend: string): Promise<DpRuntimeServer[]> {
    return this.list<DpRuntimeServer>(`${SERVICES}/runtime/backends/${enc(backend)}/servers`);
  }

  /** Drain, maint or ready. Takes effect at once and is not kept across a restart of HAProxy. */
  async setServerAdminState(backend: string, server: string, state: DpServerAdminState): Promise<void> {
    await this.ok("PUT", `${SERVICES}/runtime/backends/${enc(backend)}/servers/${enc(server)}`, { body: { name: server, admin_state: state } });
  }

  nativeStats(): Promise<DpNativeStats> {
    return this.json<DpNativeStats>("GET", `${SERVICES}/stats/native`);
  }
}

/**
 * The operations of one open transaction. Each one is sent at once with the transaction id. The first refused operation is
 * remembered and throws; `transaction()` then never commits, even if the callback swallowed the error.
 */
export class DataplaneTransaction {
  /** The first operation that was refused, or null. */
  failure: unknown = null;

  constructor(
    private readonly client: DataplaneClient,
    readonly id: string,
  ) {}

  private async change(method: string, path: string, body?: unknown): Promise<void> {
    try {
      await this.client.changeInTransaction(method, path, this.id, body);
    } catch (err) {
      this.failure ??= err;
      throw err;
    }
  }

  /** Any change under the configuration, for objects without a typed method here (ACLs, log targets, ...). */
  send(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<void> {
    return this.change(method, path, body);
  }

  createBackend(backend: DpBackend): Promise<void> {
    return this.change("POST", `${CONFIG}/backends`, backend);
  }
  replaceBackend(name: string, backend: DpBackend): Promise<void> {
    return this.change("PUT", `${CONFIG}/backends/${enc(name)}`, backend);
  }
  deleteBackend(name: string): Promise<void> {
    return this.change("DELETE", `${CONFIG}/backends/${enc(name)}`);
  }

  createServer(backend: string, server: DpServer): Promise<void> {
    return this.change("POST", `${CONFIG}/backends/${enc(backend)}/servers`, server);
  }
  replaceServer(backend: string, name: string, server: DpServer): Promise<void> {
    return this.change("PUT", `${CONFIG}/backends/${enc(backend)}/servers/${enc(name)}`, server);
  }
  deleteServer(backend: string, name: string): Promise<void> {
    return this.change("DELETE", `${CONFIG}/backends/${enc(backend)}/servers/${enc(name)}`);
  }

  createFrontend(frontend: DpFrontend): Promise<void> {
    return this.change("POST", `${CONFIG}/frontends`, frontend);
  }
  replaceFrontend(name: string, frontend: DpFrontend): Promise<void> {
    return this.change("PUT", `${CONFIG}/frontends/${enc(name)}`, frontend);
  }
  deleteFrontend(name: string): Promise<void> {
    return this.change("DELETE", `${CONFIG}/frontends/${enc(name)}`);
  }

  createBind(frontend: string, bind: DpBind): Promise<void> {
    return this.change("POST", `${CONFIG}/frontends/${enc(frontend)}/binds`, bind);
  }
  replaceBind(frontend: string, name: string, bind: DpBind): Promise<void> {
    return this.change("PUT", `${CONFIG}/frontends/${enc(frontend)}/binds/${enc(name)}`, bind);
  }
  deleteBind(frontend: string, name: string): Promise<void> {
    return this.change("DELETE", `${CONFIG}/frontends/${enc(frontend)}/binds/${enc(name)}`);
  }

  /** Creates the rule at `index` (the API numbers rules from 0). */
  createHttpRequestRule(frontend: string, index: number, rule: DpHttpRule): Promise<void> {
    return this.change("POST", `${CONFIG}/frontends/${enc(frontend)}/http_request_rules/${index}`, rule);
  }
  /** Replaces the whole list. Rules not in `rules` are removed: send the complete desired list. */
  replaceHttpRequestRules(frontend: string, rules: DpHttpRule[]): Promise<void> {
    return this.change("PUT", `${CONFIG}/frontends/${enc(frontend)}/http_request_rules`, rules);
  }
  deleteHttpRequestRule(frontend: string, index: number): Promise<void> {
    return this.change("DELETE", `${CONFIG}/frontends/${enc(frontend)}/http_request_rules/${index}`);
  }

  createBackendSwitchingRule(frontend: string, index: number, rule: DpSwitchingRule): Promise<void> {
    return this.change("POST", `${CONFIG}/frontends/${enc(frontend)}/backend_switching_rules/${index}`, rule);
  }
  /** Replaces the whole list, as `replaceHttpRequestRules` does. */
  replaceBackendSwitchingRules(frontend: string, rules: DpSwitchingRule[]): Promise<void> {
    return this.change("PUT", `${CONFIG}/frontends/${enc(frontend)}/backend_switching_rules`, rules);
  }
  deleteBackendSwitchingRule(frontend: string, index: number): Promise<void> {
    return this.change("DELETE", `${CONFIG}/frontends/${enc(frontend)}/backend_switching_rules/${index}`);
  }
}
