import type { LbCertificate } from "@lampstand/shared";

/**
 * Pure rules of the certificate jobs (docs/load-balancers.md, section 6.4): when a certificate is renewed, how long a failed
 * issue waits, what a node is called in its stored file, and which problems are worth an alert. No I/O here, so the rules are
 * unit-tested directly (apps/api/test/load-balancers-certificates-rules.test.ts).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Renew when this fraction of the lifetime is left (a third, as the design says). */
export const RENEW_REMAINING_FRACTION = 1 / 3;
/** Waits after 1, 2, 3 and then every further failure: 15 minutes, 1 hour, 6 hours, then daily (the authority's limits). */
export const RETRY_DELAYS_MS = [15 * MINUTE, HOUR, 6 * HOUR, DAY] as const;
/** A renewal that failed this many times in a row is reported. */
export const REPEATED_RENEWAL_FAILURES = 3;
/** A certificate this close to expiry is reported. */
export const EXPIRY_WARNING_MS = 14 * DAY;
/** How long a claim on a certificate row holds: longer than a full issue, which holds the cluster lease for its length. */
export const CERT_CLAIM_MS = 20 * MINUTE;
/** A cluster that is busy (another change holds its lease) is asked again after this. */
export const BUSY_RETRY_MS = 2 * MINUTE;

/** The wait before the next try after `attempts` failures in a row (1 for the first failure). */
export function retryDelayMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[index]!;
}

/** The name a certificate's file gets on a node, derived from the row so every node uses the same one. */
export function storageNameFor(certId: string): string {
  return `lampstand-${certId.replace(/-/g, "").slice(0, 24)}.pem`;
}

/** True once a third (or less) of the lifetime is left. A certificate without dates is due (it was never issued). */
export function renewalDue(notBefore: Date | null, notAfter: Date | null, now: Date): boolean {
  if (!notBefore || !notAfter) return true;
  const lifetime = notAfter.getTime() - notBefore.getTime();
  return now.getTime() >= notAfter.getTime() - lifetime * RENEW_REMAINING_FRACTION;
}

export interface ProblemInput {
  attempts: number;
  lastError: string | null;
  notAfter: Date | null;
  issued: boolean;
  now: Date;
  /** Per node: the node's id and whether it serves the stored certificate (false) or was not checked (null or true). */
  nodes: { nodeId: string; serving: boolean | null }[];
}

/**
 * The problems to report for one certificate, as stable keys sorted alphabetically: "renewal-failing", "expiring", and
 * "node-other:<node id>" for a node that serves a different certificate. An empty list means nothing to report.
 */
export function certificateProblems(input: ProblemInput): string[] {
  const out: string[] = [];
  if (input.attempts >= REPEATED_RENEWAL_FAILURES) out.push("renewal-failing");
  if (input.issued && input.notAfter && input.notAfter.getTime() - input.now.getTime() <= EXPIRY_WARNING_MS) out.push("expiring");
  for (const node of input.nodes) if (node.serving === false) out.push(`node-other:${node.nodeId}`);
  return [...new Set(out)].sort();
}

/** The alert text for one problem key, for the administrators. */
export function problemText(key: string, names: string[], attempts: number, lastError: string | null, notAfter: Date | null): { title: string; body: string } {
  const label = names.join(", ");
  if (key === "renewal-failing") {
    return {
      title: `Certificate for ${label} is not renewing`,
      body: `The last ${attempts} attempts failed${lastError ? `: ${lastError}` : ""}. Retries continue with longer waits.`,
    };
  }
  if (key === "expiring") {
    const days = notAfter ? Math.max(0, Math.ceil((notAfter.getTime() - Date.now()) / DAY)) : 0;
    return { title: `Certificate for ${label} expires soon`, body: `It expires in about ${days} day(s).${attempts > 0 && lastError ? ` The last renewal failed: ${lastError}` : ""}` };
  }
  const nodeId = key.slice("node-other:".length);
  return {
    title: `A load balancer node serves another certificate for ${label}`,
    body: `Node ${nodeId} does not present the stored certificate. Lampstand tries to redeploy it on the daily check.`,
  };
}

/** The stored state of one node as the shared type holds it, with the time of the check. */
export type NodeCertState = LbCertificate["nodes"][number];
