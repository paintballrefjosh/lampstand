import type { DesiredRoute } from "./routing-model";

/**
 * Desired state from the database rows (docs/load-balancers.md, 6.3): which endpoints get HTTPS and the redirect, and why not
 * when they do not. Pure: the rows are passed in.
 */

export interface EndpointRow {
  id: string;
  domain: string;
  aliases?: readonly string[];
  pathPrefix: string;
  backendName: string;
  https: boolean;
  redirectHttp: boolean;
  certificateId: string | null;
}

export interface CertificateRow {
  id: string;
  names: readonly string[];
  status: "pending" | "issuing" | "issued" | "failed";
  /** True when every node of the cluster holds and serves the stored certificate. */
  deployedEverywhere: boolean;
}

/**
 * Whether a certificate's names cover a host name: the same name, or a wildcard that covers one more label in front of it
 * ("*.example.org" covers "app.example.org" but not "a.b.example.org", and not "example.org").
 */
export function certificateCovers(names: readonly string[], domain: string): boolean {
  for (const name of names) {
    if (name === domain) return true;
    if (name.startsWith("*.") && !domain.startsWith("*.")) {
      const suffix = name.slice(1);
      if (!domain.endsWith(suffix)) continue;
      const label = domain.slice(0, domain.length - suffix.length);
      if (label.length > 0 && !label.includes(".")) return true;
    }
  }
  return false;
}

/**
 * The routes an apply makes: one for every name of every endpoint, with HTTPS only when its certificate is issued, of this cluster, on every node
 * and covers the name. Otherwise the endpoint is HTTP only and `note` says why (it is kept as the endpoint's last error).
 */
export function desiredRoutes(endpoints: readonly EndpointRow[], certificates: readonly CertificateRow[]): DesiredRoute[] {
  return endpoints.flatMap((e) => [e.domain, ...(e.aliases ?? [])].map((domain) => {
    const notes: string[] = [];
    let https = false;
    if (e.https) {
      const cert = certificates.find((c) => c.id === e.certificateId);
      if (!cert) notes.push("HTTPS is off: no certificate is set for this endpoint");
      else if (cert.status !== "issued") notes.push(`HTTPS is off: the certificate is ${cert.status}`);
      else if (!cert.deployedEverywhere) notes.push("HTTPS is off: the certificate is not on every node yet");
      else if (!certificateCovers(cert.names, domain)) notes.push("HTTPS is off: the certificate does not cover this name");
      else https = true;
    }
    const redirect = e.redirectHttp && https;
    if (e.redirectHttp && !https) notes.push("HTTP is not redirected to HTTPS until HTTPS is on");
    return {
      endpointId: e.id,
      domain,
      pathPrefix: e.pathPrefix,
      backend: e.backendName,
      https,
      redirect,
      note: notes.length > 0 ? notes.join("; ") : null,
    };
  }));
}

/** Each endpoint's note: what its routes say, once. A note that only some of its names have says which. */
export function endpointNotes(routes: readonly DesiredRoute[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const id of new Set(routes.map((r) => r.endpointId))) {
    const own = routes.filter((r) => r.endpointId === id);
    const notes = [...new Set(own.flatMap((r) => (r.note ? [r.note] : [])))].map((note) => {
      const names = own.filter((r) => r.note === note).map((r) => r.domain);
      return names.length === own.length ? note : `${names.join(", ")}: ${note}`;
    });
    out.set(id, notes.length > 0 ? notes.join("; ") : null);
  }
  return out;
}
