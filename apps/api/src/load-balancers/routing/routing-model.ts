import { createHash } from "node:crypto";
import type { DpBackend, DpBind, DpHttpRule, DpServer, DpSwitchingRule } from "../dataplane/types";
import {
  LB_ACME_MAP,
  LB_CERT_DIR,
  LB_CHALLENGE_PREFIX,
  LB_DEFAULT_CERT,
  LB_HTTPS_FRONTEND,
  LB_HTTP_FRONTEND,
  LB_ACME_MAP_PATH,
  compareRoutes,
  parseRouteCondition,
  routeCondition,
  type LbRoute,
} from "../shared/node-layout";
import { lbDomainSchema, lbEndpointInputSchema, type LbChange, type LbServer } from "@lampstand/shared";

/**
 * The model of routing (docs/load-balancers.md, phase 2): what a node is read into, what Lampstand wants on it, and the
 * canonical text both sides are compared with. Pure: nothing here talks to a node or the database.
 *
 * Managed objects are kept as "items": a key ("backend web", "server web/web1", "route http-in app.example.org|/api",
 * "http-rule http-in {...}") and a canonical value. The planner compares the desired items with what a node holds, and the
 * items of the last successful apply (`lb_clusters.applied_state`) say what to remove and what counts as drift.
 */

/** What one node holds, read through the Data Plane API (routing-node-ops.ts). */
export interface NodeSnapshot {
  /** The configuration version the node reported when it was read. */
  version: number;
  frontends: SnapshotFrontend[];
  backends: SnapshotBackend[];
  /** Storage names of the map files. */
  maps: string[];
  /** Storage names of the stored certificates, as the API named them. */
  certs: string[];
}

export interface SnapshotFrontend {
  name: string;
  binds: DpBind[];
  httpRules: DpHttpRule[];
  switchRules: DpSwitchingRule[];
  /** Named ACLs: `criteria` is the criterion and value, e.g. "hdr(host) -i app.example.org" or "path_beg /api". */
  acls?: SnapshotAcl[];
}

export interface SnapshotAcl {
  name: string;
  criteria: string;
}

export interface SnapshotBackend {
  name: string;
  backend: DpBackend;
  servers: DpServer[];
}

/** A backend as the database holds it, in the shape the planner needs. */
export interface DesiredBackend {
  name: string;
  balance: string;
  healthCheck: { type: "none" | "tcp" | "http"; path: string; expectStatus: number | null; intervalSec: number };
  tls: { enabled: boolean; verify: boolean };
  servers: LbServer[];
}

/** An endpoint after the certificate rules: `https` and `redirect` are the effective values. */
export interface DesiredRoute {
  endpointId: string;
  domain: string;
  pathPrefix: string;
  backend: string;
  https: boolean;
  redirect: boolean;
  /** Why HTTPS or the redirect is off, when asked for; null otherwise. */
  note: string | null;
}

export type NodeTargetFrontend = { name: string; binds: DpBind[] };

/** What the apply does on one node: storage first, then one transaction. Built by the planner; run by routing-node-ops.ts. */
export interface NodeTarget {
  nodeId: string;
  name: string;
  mapMissing: boolean;
  certMissing: boolean;
  frontends: NodeTargetFrontend[];
  backends: { name: string; action: "create" | "replace" | "delete"; body: DpBackend | null }[];
  servers: { backend: string; name: string; action: "create" | "replace" | "delete"; body: DpServer | null }[];
  /** One complete request rule list per frontend that changes (the list is replaced as a whole). */
  httpRules: { frontend: string; rules: DpHttpRule[] }[];
  /** One complete backend switching rule list per frontend that changes. */
  switchRules: { frontend: string; rules: DpSwitchingRule[] }[];
  /** The managed items this node should hold after the apply (what applied_state records on success). */
  items: Record<string, string>;
}

export interface NodePlan {
  nodeId: string;
  name: string;
  reachable: boolean;
  error: string | null;
  changes: LbChange[];
  drift: LbChange[];
}

/** One node as the planner receives it. A node that could not be read has a null snapshot and an error. */
export interface PlanNodeInput {
  id: string;
  name: string;
  reachable: boolean;
  error: string | null;
  /** The failing check's message, or null when the node passed its last check. */
  checkFailure: string | null;
  /** "" when healthy; else why the node is marked degraded (its API view may be out of date). */
  degraded: string;
  configVersion: number | null;
  snapshot: NodeSnapshot | null;
}

export interface PlanInput {
  backends: DesiredBackend[];
  routes: DesiredRoute[];
  /** The managed items of the last successful apply, per node id; null when nothing was applied yet. */
  applied: Record<string, Record<string, string>> | null;
  nodes: PlanNodeInput[];
}

export interface PlanOutput {
  planId: string;
  blockers: string[];
  nodes: NodePlan[];
  targets: NodeTarget[];
}

// ---- stored names -----------------------------------------------------------------------------------------------------

/** The name the API gives a stored certificate: the stem's dots become underscores ("a.example.org.pem" -> "a_example_org.pem"). */
export function storedCertName(requested: string): string {
  const dot = requested.lastIndexOf(".");
  if (dot <= 0) return requested;
  return `${requested.slice(0, dot).replace(/\./g, "_")}${requested.slice(dot)}`;
}

// ---- canonical text ---------------------------------------------------------------------------------------------------

const RULE_FIELDS = [
  "type",
  "cond",
  "cond_test",
  "hdr_name",
  "hdr_format",
  "redir_type",
  "redir_value",
  "redir_code",
  "return_status_code",
  "return_content_type",
  "return_content_format",
  "return_content",
] as const;

/** An HTTP request rule as one line of fixed fields. Unknown fields the API adds are ignored, so they never look like drift. */
export function canonRule(rule: Record<string, unknown>): string {
  const out: Record<string, string> = {};
  for (const field of RULE_FIELDS) {
    const value = rule[field];
    if (value !== undefined && value !== null && value !== "") out[field] = String(value);
  }
  return JSON.stringify(out);
}

/** A backend switching rule (its condition as written, whitespace collapsed, and the backend it selects). */
export function canonSwitch(rule: { cond_test?: unknown; name?: unknown }): string {
  return JSON.stringify({ test: String(rule.cond_test ?? "").replace(/\s+/g, " ").trim(), name: String(rule.name ?? "") });
}

/** The backend's balancing and HTTP check, as the planner compares them. */
export function canonBackend(backend: DpBackend): string {
  const httpchk = backend["httpchk_params"] as { method?: unknown; uri?: unknown } | undefined;
  return JSON.stringify({
    // A backend without a `balance` line runs HAProxy's default. Adoption records it as that (and refuses to adopt where a
    // `defaults` section sets another), so the two must compare equal.
    balance: backend.balance?.algorithm ? String(backend.balance.algorithm) : "roundrobin",
    httpchk: httpchk && httpchk.uri !== undefined ? `${String(httpchk.method ?? "GET")} ${String(httpchk.uri)}` : "",
  });
}

/** A server's address, weight, roles and TLS settings. Missing flags count as disabled, as HAProxy does. */
export function canonServer(server: DpServer): string {
  const ssl = server.ssl === "enabled" ? "enabled" : "disabled";
  return JSON.stringify({
    address: String(server.address),
    port: Number(server.port),
    weight: server.weight === undefined || server.weight === null ? 1 : Number(server.weight),
    backup: server.backup === "enabled" ? "enabled" : "disabled",
    check: server.check === "enabled" ? "enabled" : "disabled",
    ssl,
    verify: ssl === "enabled" ? String(server.verify ?? "") : "",
  });
}

/** The ports and TLS flags of a frontend's binds, sorted. */
export function canonBinds(binds: readonly DpBind[]): string {
  return binds
    .map((b) => `${Number(b.port)}:${b.ssl ? 1 : 0}`)
    .sort()
    .join(",");
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// ---- routes -----------------------------------------------------------------------------------------------------------

export function routeKey(route: LbRoute): string {
  return `${route.domain}|${route.pathPrefix}`;
}

/**
 * The route a switching rule serves: its canonical condition, or the named-ACL form the hand-written configuration uses
 * (`use_backend web_app1 if host_app1`, with `acl host_app1 hdr(host) -i app1.example.org`). Null when the rule is neither,
 * and then the planner never judges it. Same forms as adoption's reading (adopt/adoption-analysis.ts).
 */
export function resolveRoute(rule: { cond_test: unknown }, acls: readonly SnapshotAcl[] = []): LbRoute | null {
  const text = String(rule.cond_test).trim();
  const canonical = parseRouteCondition(text);
  if (canonical) return canonical;
  const hosts: string[] = [];
  const paths: string[] = [];
  for (const name of text.split(/\s+/)) {
    const acl = acls.find((a) => a.name === name);
    if (!acl) return null;
    const host = /^hdr\(host\)\s+(?:-i\s+)?(\S+)$/.exec(acl.criteria);
    const path = /^path_beg\s+(\S+)$/.exec(acl.criteria);
    if (host) hosts.push(host[1]!);
    else if (path) paths.push(path[1]!);
    else return null;
  }
  if (hosts.length !== 1 || paths.length > 1) return null;
  const domain = hosts[0]!.toLowerCase();
  if (domain.startsWith("*") || !lbDomainSchema.safeParse(domain).success) return null;
  const pathPrefix = paths[0] ?? "";
  if (!lbEndpointInputSchema.shape.pathPrefix.safeParse(pathPrefix).success) return null;
  return { domain, pathPrefix };
}

function hostSuffixOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const wa = a.startsWith("*.");
  const wb = b.startsWith("*.");
  if (wa && wb) return a.slice(1).endsWith(b.slice(1)) || b.slice(1).endsWith(a.slice(1));
  if (wa) return b.endsWith(a.slice(1));
  if (wb) return a.endsWith(b.slice(1));
  return false;
}

/** Two routes select some of the same requests: their hosts overlap and one path prefix is inside the other's. */
export function routesOverlap(a: LbRoute, b: LbRoute): boolean {
  if (!hostSuffixOverlap(a.domain, b.domain)) return false;
  return a.pathPrefix === "" || b.pathPrefix === "" || a.pathPrefix.startsWith(b.pathPrefix) || b.pathPrefix.startsWith(a.pathPrefix);
}

// ---- the managed HTTP rules -------------------------------------------------------------------------------------------

/** The rules every HTTP frontend gets (docs/load-balancers-trial.md, e): the challenge answer, the 404 for other tokens, the redirects, the forwarded headers. */
export function httpFrontendRules(routes: readonly DesiredRoute[]): DpHttpRule[] {
  const challenge: DpHttpRule[] = [
    {
      type: "return",
      cond: "if",
      cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} } { path,field(4,/),map_str(${LB_ACME_MAP_PATH}),length gt 0 }`,
      return_status_code: 200,
      return_content_type: "text/plain",
      return_content_format: "lf-string",
      return_content: `%[path,field(4,/),map_str(${LB_ACME_MAP_PATH})]`,
    },
    {
      type: "return",
      cond: "if",
      cond_test: `{ path_beg ${LB_CHALLENGE_PREFIX} }`,
      return_status_code: 404,
      return_content_type: "text/plain",
      return_content_format: "string",
      return_content: "notfound",
    },
  ];
  const redirects: DpHttpRule[] = routes
    .filter((r) => r.redirect)
    .map((r) => ({
      type: "redirect",
      cond: "if",
      cond_test: `${routeCondition(r)} !{ path_beg ${LB_CHALLENGE_PREFIX} }`,
      redir_type: "scheme",
      redir_value: "https",
      redir_code: 301,
    }));
  return [...challenge, ...redirects, ...forwardedRules("http", routes)];
}

/** The rules every HTTPS frontend gets: the forwarded headers for its managed routes. */
export function httpsFrontendRules(routes: readonly DesiredRoute[]): DpHttpRule[] {
  return forwardedRules("https", routes);
}

/** Every request `a` selects is selected by `b` too. */
function routeWithin(a: LbRoute, b: LbRoute): boolean {
  const host = b.domain.startsWith("*.") ? a.domain.endsWith(b.domain.slice(1)) : a.domain === b.domain;
  return host && a.pathPrefix.startsWith(b.pathPrefix);
}

/**
 * The forwarded headers, for the requests of managed routes only. A frontend also serves the operator's own sites, and some
 * refuse a header they were not set up for (Home Assistant answers 400 to an unexpected X-Forwarded-For). A route inside
 * another gets no rule of its own, so that the address is not added twice.
 */
function forwardedRules(proto: "http" | "https", routes: readonly DesiredRoute[]): DpHttpRule[] {
  const conditions = [...routes]
    .sort(compareRoutes)
    .filter((r, i, all) => !all.some((other, j) => j !== i && routeWithin(r, other) && (j < i || !routeWithin(other, r))))
    .map(routeCondition);
  return conditions.flatMap((cond_test): DpHttpRule[] => [
    { type: "set-header", cond: "if", cond_test, hdr_name: "X-Forwarded-Proto", hdr_format: proto },
    { type: "add-header", cond: "if", cond_test, hdr_name: "X-Forwarded-For", hdr_format: "%[src]" },
  ]);
}

/** The switching rules of a frontend: the managed routes, most specific first. */
export function switchRulesFor(routes: readonly DesiredRoute[]): DpSwitchingRule[] {
  return [...routes]
    .sort((a, b) => compareRoutes(a, b))
    .map((r) => ({ cond: "if", cond_test: routeCondition(r), name: r.backend }));
}

/** A rule as sent back: the API's index is dropped (it numbers the list itself). */
export function withoutIndex<T extends { index?: number }>(rule: T): T {
  const { index: _index, ...rest } = rule;
  return rest as T;
}

/** Frontend bind expectations for the two frontends Lampstand may create. */
export const EXPECTED_BINDS = {
  http: [{ name: "http", address: "*", port: 80, ssl: false }],
  https: [{ name: "https", address: "*", port: 443, ssl: true, ssl_certificate: LB_CERT_DIR }],
} as const;

export const OUR_FRONTENDS = { http: LB_HTTP_FRONTEND, https: LB_HTTPS_FRONTEND } as const;
export const OUR_MAP = LB_ACME_MAP;
export const OUR_CERT = LB_DEFAULT_CERT;

/** The backend object the Data Plane API gets (the health check is the backend's httpchk, the server flags carry the rest). */
export function backendBody(b: DesiredBackend): DpBackend {
  const body: DpBackend = { name: b.name, balance: { algorithm: b.balance } };
  // The node drops httpchk_params without adv_check. HTTP/1.0 because no Host header is sent: a strict server answers
  // an HTTP/1.1 request without one with 400, and the healthy server would be marked down.
  if (b.healthCheck.type === "http") {
    body["adv_check"] = "httpchk";
    body["httpchk_params"] = { method: "GET", uri: b.healthCheck.path, version: "HTTP/1.0" };
  }
  return body;
}

export function serverBody(s: LbServer, b: DesiredBackend): DpServer {
  const body: DpServer = {
    name: s.name,
    address: s.address,
    port: s.port,
    weight: s.weight,
    backup: s.backup ? "enabled" : "disabled",
    check: b.healthCheck.type === "none" ? "disabled" : "enabled",
    ssl: b.tls.enabled ? "enabled" : "disabled",
  };
  if (b.tls.enabled) body.verify = b.tls.verify ? "required" : "none";
  return body;
}

/** Item keys, one per kind of managed object. */
export const itemKey = {
  map: (name: string) => `map ${name}`,
  cert: (name: string) => `cert ${name}`,
  backend: (name: string) => `backend ${name}`,
  server: (backend: string, name: string) => `server ${backend}/${name}`,
  httpRule: (frontend: string, canon: string) => `http-rule ${frontend} ${canon}`,
  route: (frontend: string, key: string) => `route ${frontend} ${key}`,
};

/** The items a node holds, read from its snapshot: managed or not, the planner decides which ones it looks at. */
export function actualItems(snap: NodeSnapshot): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of snap.maps) out[itemKey.map(name)] = "1";
  for (const name of snap.certs) {
    if (name === OUR_CERT || name === storedCertName(OUR_CERT)) out[itemKey.cert(OUR_CERT)] = "1";
  }
  for (const b of snap.backends) {
    out[itemKey.backend(b.name)] = canonBackend(b.backend);
    for (const s of b.servers) out[itemKey.server(b.name, s.name)] = canonServer(s);
  }
  for (const f of snap.frontends) {
    for (const r of f.httpRules) out[itemKey.httpRule(f.name, canonRule(r))] = "1";
    for (const r of f.switchRules) {
      const parsed = resolveRoute(r, f.acls ?? []);
      if (parsed) out[itemKey.route(f.name, routeKey(parsed))] = String(r.name);
    }
  }
  return out;
}

export { parseRouteCondition, routeCondition };

/** A change in the form the plan shows. */
export function change(action: LbChange["action"], object: string, before: string | null, after: string | null): LbChange {
  return { action, object, before, after };
}
