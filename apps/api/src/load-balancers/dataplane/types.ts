/**
 * Shapes of the Data Plane API (HAProxy Data Plane API 3.2, docs/load-balancers-trial.md, "API reference"). Only the fields
 * Lampstand uses are named; every object also carries the API's other fields, which are kept (`[field: string]: unknown`).
 * Names are the API's own (snake_case where the API uses it), so bodies are sent unchanged.
 */

/** A named object of the configuration: backend, frontend, bind, server (names are the API's). */
export interface DpNamed {
  name: string;
  [field: string]: unknown;
}

export interface DpBackend extends DpNamed {
  balance?: { algorithm: string };
}

export interface DpServer extends DpNamed {
  address: string;
  port?: number;
  check?: "enabled" | "disabled";
}

export interface DpFrontend extends DpNamed {
  default_backend?: string;
}

export interface DpBind extends DpNamed {
  address: string;
  port?: number;
  ssl?: boolean;
  ssl_certificate?: string;
}

/** An HTTP request rule. `index` is its position in the list (the API numbers from 0). */
export interface DpHttpRule {
  index?: number;
  type?: string;
  cond?: string;
  cond_test?: string;
  [field: string]: unknown;
}

/** A backend switching rule: a condition that selects a backend by name. */
export interface DpSwitchingRule {
  index?: number;
  cond: string;
  cond_test: string;
  name: string;
  [field: string]: unknown;
}

/** One stored file: a map (`acme.map`) or a certificate, as the storage endpoints list them. */
export interface DpStorageFile {
  storage_name: string;
  file: string;
  description: string;
  [field: string]: unknown;
}

/** A map as the running process has it (`/runtime/maps`). */
export interface DpRuntimeMap {
  id: string;
  storage_name: string;
  file: string;
  description: string;
  [field: string]: unknown;
}

export interface DpMapEntry {
  id: string;
  key: string;
  value: string;
}

/** A server as the running process has it. `admin_state` is ready, drain or maint. */
export interface DpRuntimeServer {
  id: string;
  name: string;
  address: string;
  port: number | null;
  admin_state: "ready" | "drain" | "maint" | string;
  operational_state: string;
}

export type DpServerAdminState = "ready" | "drain" | "maint";

/** `GET stats/native`: one entry per proxy and server. `type` is "frontend", "backend" or "server". */
export interface DpNativeStats {
  runtimeAPI: string;
  stats: { name: string; type?: string; stats: Record<string, unknown> }[];
}

/** One reload as the API reports it. `status` is in_progress, succeeded or failed. */
export interface DpReload {
  id: string;
  reload_timestamp: number;
  response: string;
  status?: "in_progress" | "succeeded" | "failed";
}

/** A reload that finished successfully. */
export interface ReloadOutcome {
  id: string;
  response: string;
}

/** What a transaction returns: the callback's result and the reload that applied the commit. */
export interface TransactionResult<T> {
  result: T;
  /** "" when the node reloaded but never listed the reload (the running process changed instead). */
  reloadId: string;
}
