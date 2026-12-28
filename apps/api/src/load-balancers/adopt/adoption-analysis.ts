import {
  LB_BALANCE,
  lbBackendInputSchema,
  lbDomainSchema,
  lbEndpointInputSchema,
  lbObjectNameSchema,
  type LbAdoptable,
  type LbBackendInput,
  type LbServer,
} from "@lampstand/shared";
import { parseRouteCondition } from "../shared/node-layout";
import { compareNodeConfigs, parseSections } from "../status/config-text";

/**
 * Adoption (docs/load-balancers.md, phase 5): reads what a cluster's nodes already run and says which backends and routes
 * Lampstand could take over. Pure: it works on configuration text, so the same answer comes from a node or a fixture.
 *
 * Conservative by design. A backend or route is "supported" only when every directive on it maps to a setting Lampstand
 * can represent and write back; anything else is reported with its reason, because a later apply would otherwise drop it
 * silently. Unknown directives, options, or differences between nodes all make an object unsupported.
 */

export interface AdoptNodeText {
  nodeId: string;
  name: string;
  /** The node's haproxy.cfg as the Data Plane API returns it (raw). */
  text: string;
}

export interface AdoptUnreadable {
  nodeId: string;
  name: string;
  message: string;
}

export interface AdoptRouteDetail {
  domain: string;
  pathPrefix: string;
  backend: string;
  https: boolean;
  redirectHttp: boolean;
}

export interface AdoptAnalysis {
  adoptable: LbAdoptable;
  /** The backends that are supported, by name. */
  backendInputs: Map<string, LbBackendInput>;
  /** The supported routes, by `routeKey`. */
  routeDetails: Map<string, AdoptRouteDetail>;
}

export interface AdoptAnalysisInput {
  /** Nodes that were read, in apply order. The first one supplies the objects; the others are compared with it. */
  readable: AdoptNodeText[];
  unreadable: AdoptUnreadable[];
  managedBackends: ReadonlySet<string>;
  /** Managed routes, as `routeKey(domain, pathPrefix)`. */
  managedRoutes: ReadonlySet<string>;
}

export function routeKey(domain: string, pathPrefix: string): string {
  return `${domain} ${pathPrefix}`;
}

type BackendParse = { input: LbBackendInput } | { reason: string };

/** Options on a server line that Lampstand can write back. Anything else makes the backend unsupported. */
const DEFAULT_INTERVAL_SEC = 2; // HAProxy's default `inter` is 2000 ms.
const SCHEMA_DEFAULT_INTERVAL_SEC = 5;

/** The directives of a `defaults` section that change how backends check or balance their servers. */
const DEFAULTS_THAT_CHANGE_BACKENDS = /^(default-server|option\s+httpchk|http-check|balance)\b/;

function parseInter(value: string): number | string {
  const m = /^(\d+)(ms|s)?$/.exec(value);
  if (!m) return `inter ${value} is not understood`;
  const n = Number(m[1]);
  const unit = m[2] ?? "ms";
  if (unit === "s") return n;
  if (n % 1000 !== 0) return `inter ${value} is not a whole number of seconds`;
  return n / 1000;
}

/** One backend section as Lampstand's model. Every line must be one of the forms below, or the backend is unsupported. */
export function parseBackend(name: string, lines: string[]): BackendParse {
  let balance: string | null = null;
  let httpPath: string | null = null;
  let expectStatus: number | null = null;
  const servers: string[][] = [];

  for (const line of lines) {
    if (line === "mode http") continue;
    let m: RegExpExecArray | null;
    if ((m = /^mode (\S+)$/.exec(line))) return { reason: `mode ${m[1]} is not HTTP` };
    if ((m = /^balance (\S+)$/.exec(line))) {
      if (balance !== null) return { reason: "two balance lines" };
      balance = m[1]!;
      continue;
    }
    if ((m = /^option httpchk GET (\S+)$/.exec(line))) {
      if (httpPath !== null) return { reason: "two health check lines" };
      httpPath = m[1]!;
      continue;
    }
    if (/^option httpchk\b/.test(line)) return { reason: `"${line}": only GET with a path is a health check Lampstand manages` };
    if ((m = /^http-check expect status (\d{3})$/.exec(line))) {
      if (expectStatus !== null) return { reason: "two expect lines" };
      expectStatus = Number(m[1]);
      continue;
    }
    if (/^http-check\b/.test(line)) return { reason: `"${line}" is an HTTP check Lampstand does not manage` };
    if (/^server\s/.test(line)) {
      servers.push(line.split(" "));
      continue;
    }
    return { reason: `"${line}" is not a setting Lampstand manages` };
  }

  const balanceAlg = balance ?? "roundrobin";
  if (!(LB_BALANCE as readonly string[]).includes(balanceAlg)) return { reason: `balance ${balanceAlg} is not one Lampstand manages` };
  if (servers.length === 0) return { reason: "it has no servers" };

  const built: LbServer[] = [];
  const intervals = new Set<number>();
  const sslFlags: boolean[] = [];
  const verifyValues: (boolean | null)[] = [];
  const checkFlags: boolean[] = [];

  for (const tokens of servers) {
    const serverName = tokens[1] ?? "";
    const addr = tokens[2] ?? "";
    if (!lbObjectNameSchema.safeParse(serverName).success) return { reason: `server name "${serverName}" is not one Lampstand can use` };
    const am = /^([^\s:[\]]+):(\d+)$/.exec(addr);
    if (!am) return { reason: `server ${serverName} has no plain address and port (${addr})` };

    let weight = 1; // HAProxy's default.
    let check = false;
    let backup = false;
    let ssl = false;
    let verify: boolean | null = null;
    let inter: number | null = null;
    const opts = tokens.slice(3);
    for (let i = 0; i < opts.length; i++) {
      const opt = opts[i]!;
      if (opt === "check") check = true;
      else if (opt === "backup") backup = true;
      else if (opt === "ssl") ssl = true;
      // What the Data Plane API writes for a flag that is off, on servers Lampstand itself created too.
      else if (opt === "no-check") check = false;
      else if (opt === "no-backup") backup = false;
      else if (opt === "no-ssl") ssl = false;
      else if (opt === "weight") {
        const w = Number(opts[++i]);
        if (!Number.isInteger(w)) return { reason: `server ${serverName}: weight is not a whole number` };
        weight = w;
      } else if (opt === "inter") {
        const parsed = parseInter(opts[++i] ?? "");
        if (typeof parsed === "string") return { reason: `server ${serverName}: ${parsed}` };
        inter = parsed;
      } else if (opt === "verify") {
        const v = opts[++i];
        if (v === "required") verify = true;
        else if (v === "none") verify = false;
        else return { reason: `server ${serverName}: verify ${v ?? ""} is not one Lampstand manages` };
      } else {
        return { reason: `server ${serverName}: option "${opt}" is not one Lampstand manages` };
      }
    }
    checkFlags.push(check);
    if (check) intervals.add(inter ?? DEFAULT_INTERVAL_SEC);
    sslFlags.push(ssl);
    verifyValues.push(verify);
    built.push({ name: serverName, address: am[1]!, port: Number(am[2]), weight, backup });
  }

  // Health check: one type for the whole backend.
  const anyCheck = checkFlags.some(Boolean);
  const allCheck = checkFlags.every(Boolean);
  let type: "none" | "tcp" | "http";
  if (httpPath !== null) {
    if (!allCheck) return { reason: "some servers have no health check, but the backend's check is HTTP" };
    type = "http";
  } else if (anyCheck) {
    if (!allCheck) return { reason: "only some servers have a health check" };
    type = "tcp";
  } else {
    type = "none";
  }
  if (expectStatus !== null && type !== "http") return { reason: "an expected status needs the HTTP health check" };
  // Apply cannot write this line yet, so adopting it would leave the cluster unable to apply.
  if (expectStatus !== null) return { reason: "an expected HTTP status is not supported yet" };
  if (intervals.size > 1) return { reason: "servers are checked at different intervals" };
  const intervalSec = intervals.size === 1 ? [...intervals][0]! : SCHEMA_DEFAULT_INTERVAL_SEC;

  // TLS to the servers: all of them or none, and verification must be stated.
  const allSsl = sslFlags.every(Boolean);
  if (sslFlags.some(Boolean) && !allSsl) return { reason: "only some servers use TLS" };
  if (allSsl) {
    if (verifyValues.some((v) => v === null)) return { reason: "TLS to the servers without a stated verify setting (HAProxy's default depends on the CA)" };
    if (new Set(verifyValues).size > 1) return { reason: "servers differ in whether they verify TLS" };
  } else if (verifyValues.some((v) => v !== null)) {
    return { reason: "verify is set on servers that do not use TLS" };
  }
  const verifyTls = allSsl ? verifyValues[0] === true : true;

  const candidate = {
    name,
    balance: balanceAlg,
    healthCheck: { type, path: type === "http" ? httpPath! : "/", expectStatus, intervalSec },
    tls: { enabled: allSsl, verify: verifyTls },
    servers: built,
  };
  const parsed = lbBackendInputSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { reason: `${issue?.path.join(".") || "backend"}: ${issue?.message ?? "not valid"}` };
  }
  return { input: parsed.data };
}

type AclDef = { host?: string; path?: string };

/** `hdr(host) -i name`, optionally with `path_beg` on the same line, or a lone `path_beg`. Null for anything else. */
function parseAcl(criteria: string): AclDef | null {
  let m = /^hdr\(host\)\s+-i\s+(\S+)(?:\s+path_beg\s+(\S+))?$/.exec(criteria);
  if (m) return m[2] !== undefined ? { host: m[1]!, path: m[2] } : { host: m[1]! };
  m = /^path_beg\s+(\S+)$/.exec(criteria);
  if (m) return { path: m[1]! };
  return null;
}

/** A host named in an ACL: an exact name only (wildcards are not in this form), in the schema's form. */
function aclHost(host: string): string | null {
  if (host.startsWith("*")) return null;
  const parsed = lbDomainSchema.safeParse(host);
  return parsed.success ? parsed.data : null;
}

function aclPath(path: string): string | null {
  const parsed = lbEndpointInputSchema.shape.pathPrefix.safeParse(path);
  return parsed.success ? parsed.data : null;
}

type RouteSource =
  | { kind: "route"; domain: string; pathPrefix: string; backend: string; frontend: string; https: boolean }
  | { kind: "unsupported"; domain: string; pathPrefix: string; backend: string; frontend: string; https: boolean; reason: string };

/** The routes a frontend's `use_backend` lines describe. Anything else is reported as unsupported. */
function routesOfFrontend(frontend: string, lines: string[], https: boolean): RouteSource[] {
  const acls = new Map<string, AclDef | null>();
  for (const line of lines) {
    const m = /^acl\s+(\S+)\s+(.+)$/.exec(line);
    if (m) acls.set(m[1]!, parseAcl(m[2]!));
  }
  const out: RouteSource[] = [];
  for (const line of lines) {
    if (!/^use_backend\s/.test(line)) continue;
    const m = /^use_backend\s+(\S+)\s+if\s+(.+)$/.exec(line);
    const backend = /^use_backend\s+(\S+)/.exec(line)?.[1] ?? "";
    const bad = (reason: string, domain = "", pathPrefix = "") => out.push({ kind: "unsupported", domain, pathPrefix, backend, frontend, https, reason });
    if (!m) {
      bad(`"${line}" is not a rule on a host and path Lampstand can represent`);
      continue;
    }
    const cond = m[2]!.trim();
    if (cond.startsWith("{")) {
      const route = parseRouteCondition(cond);
      if (!route) bad(`"${line}" is a condition Lampstand does not manage`);
      else out.push({ kind: "route", ...route, backend, frontend, https });
      continue;
    }
    const names = cond.split(/\s+/);
    const hosts: string[] = [];
    const paths: string[] = [];
    let ok = true;
    for (const name of names) {
      const acl = acls.get(name);
      if (!acl) {
        ok = false;
        break;
      }
      if (acl.host !== undefined) hosts.push(acl.host);
      if (acl.path !== undefined) paths.push(acl.path);
    }
    if (!ok || hosts.length !== 1 || paths.length > 1) {
      bad(`"${line}" uses ACLs Lampstand cannot represent (one host, and at most one path prefix)`);
      continue;
    }
    const domain = aclHost(hosts[0]!);
    const pathPrefix = paths.length === 1 ? aclPath(paths[0]!) : "";
    if (domain === null || pathPrefix === null) {
      bad(`"${line}": the host or path is not one Lampstand can use`);
      continue;
    }
    out.push({ kind: "route", domain, pathPrefix, backend, frontend, https });
  }
  return out;
}

/**
 * What adoption can take over from the nodes. `readable` must not be empty (the caller reads at least one node). A node that
 * cannot be read makes every object unsupported: the others cannot be checked against it, so a difference would go unseen.
 */
export function analyseAdoption(input: AdoptAnalysisInput): AdoptAnalysis {
  const [first] = input.readable;
  if (!first) throw new Error("analyseAdoption needs at least one node that was read");
  const base = parseSections(first.text);
  const differing = new Set(compareNodeConfigs(input.readable.map((n) => ({ nodeId: n.nodeId, text: n.text }))).map((d) => d.section));

  const names = input.unreadable.map((n) => n.name);
  const unreadableReason =
    names.length > 0 ? `${names.join(", ")} could not be read, so the objects cannot be checked against the other nodes` : null;
  const defaultsReason = [...base].some(
    ([key, lines]) => key.startsWith("defaults") && lines.some((l) => DEFAULTS_THAT_CHANGE_BACKENDS.test(l)),
  )
    ? "the defaults section sets health checks, balancing or server options that Lampstand does not manage"
    : null;
  const globalReason = unreadableReason ?? defaultsReason;

  // Backends.
  const backends: LbAdoptable["backends"] = [];
  const backendInputs = new Map<string, LbBackendInput>();
  const backendReason = new Map<string, string>();
  for (const [key, lines] of base) {
    if (!key.startsWith("backend ")) continue;
    const name = key.slice("backend ".length).trim();
    let reason: string | null = globalReason;
    let parsedInput: LbBackendInput | null = null;
    if (reason === null && differing.has(key)) reason = "it differs between the nodes";
    if (reason === null) {
      const result = parseBackend(name, lines);
      if ("reason" in result) reason = result.reason;
      else parsedInput = result.input;
    }
    if (reason === null && parsedInput) backendInputs.set(name, parsedInput);
    else backendReason.set(name, reason ?? "not supported");
    backends.push({
      name,
      supported: reason === null,
      reason,
      managed: input.managedBackends.has(name),
      backend: reason === null ? parsedInput : null,
    });
  }

  // Routes, from every frontend.
  const sources: RouteSource[] = [];
  let redirectsToHttps = false;
  for (const [key, lines] of base) {
    if (!key.startsWith("frontend ")) continue;
    const frontend = key.slice("frontend ".length).trim();
    const binds = lines.filter((l) => /^bind\s/.test(l));
    const sslBinds = binds.filter((l) => /\sssl(\s|$)/.test(l)).length;
    const https = sslBinds > 0;
    if (!https && lines.some((l) => /^http-request redirect scheme https(\s|$)/.test(l))) redirectsToHttps = true;
    let reason: string | null = globalReason;
    if (reason === null && sslBinds > 0 && sslBinds < binds.length) reason = `frontend ${frontend} mixes HTTP and HTTPS binds`;
    if (reason === null && differing.has(key)) reason = `frontend ${frontend} differs between the nodes`;
    const found: RouteSource[] = routesOfFrontend(frontend, lines, https).map((s) =>
      reason === null
        ? s
        : { kind: "unsupported" as const, domain: s.kind === "route" ? s.domain : "", pathPrefix: s.kind === "route" ? s.pathPrefix : "", backend: s.backend, frontend, https, reason: reason! },
    );
    sources.push(...found);
  }

  // Group the routes by host and path: one endpoint per route.
  const groups = new Map<string, RouteSource[]>();
  const rows: LbAdoptable["routes"] = [];
  const details = new Map<string, AdoptRouteDetail>();
  const ordered: { key: string; source: RouteSource }[] = [];
  // Unsupported lines keep their place in the list; supported routes are listed once, at their first line.
  for (const s of sources) {
    if (s.kind === "unsupported") {
      ordered.push({ key: `unsupported ${ordered.length}`, source: s });
      continue;
    }
    const key = routeKey(s.domain, s.pathPrefix);
    if (!groups.has(key)) {
      groups.set(key, []);
      ordered.push({ key, source: s });
    }
    groups.get(key)!.push(s);
  }

  for (const { key, source } of ordered) {
    if (source.kind === "unsupported") {
      rows.push({
        domain: source.domain,
        pathPrefix: source.pathPrefix,
        backend: source.backend,
        supported: false,
        reason: `${source.frontend}: ${source.reason}`,
        managed: false,
      });
      continue;
    }
    const group = groups.get(key)!;
    const domain = source.domain;
    const pathPrefix = source.pathPrefix;
    const managed = input.managedRoutes.has(key);
    const targets = new Set(group.map((g) => g.backend));
    let reason: string | null = null;
    if (targets.size > 1) reason = `the route goes to different backends (${[...targets].join(", ")})`;
    else if (!base.has(`backend ${source.backend}`)) reason = `there is no backend ${source.backend} on the nodes`;
    else if (backendReason.has(source.backend)) reason = `its backend ${source.backend} is not supported: ${backendReason.get(source.backend)}`;
    const https = group.some((g) => g.https);
    rows.push({ domain, pathPrefix, backend: source.backend, supported: reason === null, reason, managed });
    if (reason === null) {
      details.set(key, { domain, pathPrefix, backend: source.backend, https, redirectHttp: https && redirectsToHttps });
    }
  }

  return {
    adoptable: { backends, routes: rows },
    backendInputs,
    routeDetails: details,
  };
}
