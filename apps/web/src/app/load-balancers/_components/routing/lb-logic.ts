import type { LbApply, LbBackend, LbCertMethod, LbCertificate, LbDnsResult, LbNodeStatus, LbPlan } from "@lampstand/shared";

/**
 * Pure rules for the load balancer pages (no React, no fetch), unit-tested in lb-logic.test.ts. The API enforces the
 * same rules; these only decide what the page offers and what it says.
 */

/** Names typed by a person: commas, spaces or new lines between them. Lower-cased, duplicates dropped, order kept. */
export function parseNames(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const n = raw.trim().toLowerCase();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/** True when a wildcard name is requested with HTTP validation, which the API refuses. */
export function wildcardWithHttp(names: readonly string[], method: LbCertMethod): boolean {
  return method === "http-01" && names.some((n) => n.startsWith("*."));
}

/** Whether a certificate's names cover a domain (a wildcard covers exactly one more label). */
export function certCovers(names: readonly string[], domain: string): boolean {
  const d = domain.toLowerCase();
  return names.some((n) => {
    const name = n.toLowerCase();
    if (name === d) return true;
    if (!name.startsWith("*.")) return false;
    const suffix = name.slice(1);
    return d.endsWith(suffix) && d.length > suffix.length && !d.slice(0, d.length - suffix.length).includes(".");
  });
}

/** Why "Apply" is disabled, or null when it may be pressed. */
export function applyBlockReason(plan: LbPlan | null, canChange: boolean): string | null {
  if (!canChange) return "Only a load balancer admin can apply changes.";
  if (!plan) return "Review the changes first.";
  if (plan.blockers.length > 0) return "Resolve the blockers below before applying.";
  const unreachable = plan.nodes.some((n) => !n.reachable);
  if (unreachable) return "A node could not be read. Fix it before applying.";
  const count = plan.nodes.reduce((sum, n) => sum + n.changes.length, 0);
  if (count === 0) return "Nothing to change.";
  return null;
}

/**
 * The button to draw attention to, or null. `pending` says the saved routing differs from the nodes. A reviewed plan that
 * may be applied points at Apply; after a refused apply the way forward is to review again.
 */
export function nextStep(s: { plan: LbPlan | null; pending: boolean; canChange: boolean; busy: boolean; applyFailed: boolean }): "review" | "apply" | null {
  if (!s.canChange || s.busy) return null;
  if (s.applyFailed) return "review";
  if (s.plan) return applyBlockReason(s.plan, s.canChange) === null ? "apply" : null;
  return s.pending ? "review" : null;
}

export function planChangeCount(plan: LbPlan): number {
  return plan.nodes.reduce((sum, n) => sum + n.changes.length, 0);
}

export function planDriftCount(plan: LbPlan): number {
  return plan.nodes.reduce((sum, n) => sum + n.drift.length, 0);
}

/** Plain words for the final state of an apply. */
export function applyOutcome(apply: Pick<LbApply, "status">): { tone: "ok" | "warn" | "bad" | "busy"; text: string } {
  switch (apply.status) {
    case "running":
      return { tone: "busy", text: "Applying. Each node is changed in turn." };
    case "succeeded":
      return { tone: "ok", text: "Applied to every node." };
    case "reverted":
      return { tone: "warn", text: "A node failed. The nodes changed so far were put back to their previous configuration." };
    case "revert_failed":
      return {
        tone: "bad",
        text: "A node failed and putting the nodes back did not finish. Check the log and the nodes before changing anything else.",
      };
    case "failed":
      return { tone: "bad", text: "The apply failed. Nothing was left changed." };
  }
}

/** Status text for one DNS result. `existing` is what is there now when the status is "exists". */
export function dnsResultText(r: LbDnsResult["results"][number]): string {
  switch (r.status) {
    case "created":
      return "Record created.";
    case "replaced":
      return "Existing record replaced.";
    case "exists":
      return r.existing ? `A record already exists: ${r.existing}. It was left alone.` : "A record already exists and was left alone.";
    case "error":
      return r.message ?? "The record could not be created.";
  }
}

/** Providers whose existing record can be replaced after the person has confirmed it. */
export function replaceableProviders(results: LbDnsResult["results"]): ("cloudflare" | "technitium")[] {
  return [...new Set(results.filter((r) => r.status === "exists").map((r) => r.provider))];
}

/** Whole days until a certificate expires (negative once expired), or null when it has no expiry yet. */
export function daysUntil(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.floor((t - now.getTime()) / 86_400_000);
}

export function certExpiryText(cert: Pick<LbCertificate, "notAfter" | "status">, now: Date): string {
  if (cert.status !== "issued") return "Not issued yet";
  const days = daysUntil(cert.notAfter, now);
  if (days === null) return "Unknown";
  if (days < 0) return `Expired ${-days} day${-days === 1 ? "" : "s"} ago`;
  return `${days} day${days === 1 ? "" : "s"} left`;
}

/** Certificates still being worked on, so the page keeps polling. */
export function certsBusy(certs: readonly Pick<LbCertificate, "status">[]): boolean {
  return certs.some((c) => c.status === "pending" || c.status === "issuing");
}

/** The text of a `{ message }` or `{ error }` body from the API, with a fallback that names the status. */
export function apiMessage(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null) {
    const rec = body as Record<string, unknown>;
    const m = rec.message;
    if (typeof m === "string" && m) return m;
    if (Array.isArray(m)) {
      const parts = m.filter((x): x is string => typeof x === "string");
      if (parts.length) return parts.join(" ");
    }
    if (typeof rec.error === "string" && rec.error) return rec.error;
  }
  return `Request failed (HTTP ${status})`;
}

/** What one node reports now; `status` is null when it could not be read. */
export interface NodeHealth {
  name: string;
  status: LbNodeStatus | null;
}

export interface BackendHealth {
  state: "up" | "down" | "unchecked" | "unknown";
  text: string;
}

/**
 * A backend's health across the cluster's nodes, as their health checks report it. "down" when any node has the backend or
 * one of its servers down (a server set to drain or maintenance is not a failure, unless that leaves the backend down).
 * "up" only when every node was read, has the backend and reports nothing down.
 */
export function backendHealth(backend: Pick<LbBackend, "name" | "healthCheck">, nodes: readonly NodeHealth[]): BackendHealth {
  if (backend.healthCheck.type === "none") return { state: "unchecked", text: "Not checked" };
  const down: string[] = [];
  const unknown: string[] = [];
  for (const node of nodes) {
    if (!node.status) {
      unknown.push(`${node.name} could not be read`);
      continue;
    }
    const found = node.status.backends.find((b) => b.name === backend.name);
    if (!found) {
      unknown.push(`not on ${node.name}`);
      continue;
    }
    const servers = found.servers.filter((s) => s.status.toLowerCase().startsWith("down")).map((s) => s.name);
    if (!found.status.toLowerCase().startsWith("up")) down.push(`backend down on ${node.name}`);
    else if (servers.length) down.push(`${servers.join(", ")} down on ${node.name}`);
  }
  if (down.length) return { state: "down", text: down.join("; ") };
  if (unknown.length) return { state: "unknown", text: unknown.join("; ") };
  if (!nodes.length) return { state: "unknown", text: "No nodes" };
  return { state: "up", text: "Healthy" };
}

export type ServerAdminState = "ready" | "drain" | "maint";

/**
 * The state one server is set to on each node that could be read. A node reports "drain" or "maint" when the server is set
 * to it, and otherwise what its health check says ("up", "down", "no check"), which is a server that is ready.
 */
export function serverStates(backend: string, server: string, nodes: readonly NodeHealth[]): { node: string; state: ServerAdminState }[] {
  return nodes.flatMap((node) => {
    const found = node.status?.backends.find((b) => b.name === backend)?.servers.find((s) => s.name === server);
    if (!found) return [];
    const word = found.status.toLowerCase();
    return [{ node: node.name, state: word.startsWith("drain") ? ("drain" as const) : word.startsWith("maint") ? ("maint" as const) : ("ready" as const) }];
  });
}
