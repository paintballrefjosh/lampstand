/**
 * What Lampstand puts on a node, and how a managed route is written. Routing (which writes it), certificates (which use
 * the map and the certificate folder) and adoption (which reads it) all go through these definitions.
 *
 * A route is one backend switching rule in each frontend that serves it:
 *   use_backend <backend> if { hdr(host),field(1,:),lower -m str <domain> } [{ path_beg <prefix> }]
 * A wildcard "*.example.org" uses `-m end .example.org`. Rules are ordered exact before wildcard, longer path first.
 */
export const LB_HTTP_FRONTEND = "lampstand_http";
export const LB_HTTPS_FRONTEND = "lampstand_https";
export const LB_ACME_MAP = "lampstand_acme.map";
export const LB_ACME_MAP_PATH = `/etc/haproxy/maps/${LB_ACME_MAP}`;
export const LB_CERT_DIR = "/etc/haproxy/ssl/";
/** Sorts first in the certificate folder, so HAProxy serves it for names no certificate covers. */
export const LB_DEFAULT_CERT = "000-lampstand-default.pem";
export const LB_CHALLENGE_PREFIX = "/.well-known/acme-challenge/";

export interface LbRoute {
  domain: string;
  pathPrefix: string;
}

/** The condition (cond_test) of a managed route. Domain and prefix are already validated by the shared schemas. */
export function routeCondition({ domain, pathPrefix }: LbRoute): string {
  const host = domain.startsWith("*.")
    ? `{ hdr(host),field(1,:),lower -m end ${domain.slice(1)} }`
    : `{ hdr(host),field(1,:),lower -m str ${domain} }`;
  return pathPrefix ? `${host} { path_beg ${pathPrefix} }` : host;
}

const CONDITION_RE = /^\{ hdr\(host\),field\(1,:\),lower -m (str|end) ([a-z0-9.-]+) \}(?: \{ path_beg (\/[A-Za-z0-9._~/-]*) \})?$/;

/** The reverse of routeCondition; null for a condition in any other form. */
export function parseRouteCondition(condTest: string): LbRoute | null {
  const m = CONDITION_RE.exec(condTest.trim().replace(/\s+/g, " "));
  if (!m) return null;
  const [, kind, host, prefix] = m;
  if (kind === "end" && !host!.startsWith(".")) return null;
  return { domain: kind === "end" ? `*${host}` : host!, pathPrefix: prefix ?? "" };
}

/** Most specific first: exact hosts before wildcards, then the longer host, then the longer path. */
export function compareRoutes(a: LbRoute, b: LbRoute): number {
  const wild = (r: LbRoute) => (r.domain.startsWith("*.") ? 1 : 0);
  return wild(a) - wild(b) || b.domain.length - a.domain.length || a.domain.localeCompare(b.domain) || b.pathPrefix.length - a.pathPrefix.length || a.pathPrefix.localeCompare(b.pathPrefix);
}
