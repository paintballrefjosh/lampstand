/**
 * Best-effort probe of the Fiery REST API for active-job count. EFI Fiery API
 * v5 uses an `api-key` header for auth. Older firmware needs session login —
 * not handled here. On any failure (no URL, wrong key, server down, JSON
 * shape change) we return `{ queueDepth: null, error }` and the caller leaves
 * the SNMP-derived status alone.
 */
import { trimTrailingSlashes } from "@lampstand/shared";
import { outboundBlockedMessage, outboundFetch } from "../net/outbound";

export interface FieryProbeOptions {
  apiUrl: string;
  apiKey: string;
  timeoutMs: number;
}

export interface FieryProbeResult {
  queueDepth: number | null;
  error?: string;
}

export async function probeFieryQueue(opts: FieryProbeOptions): Promise<FieryProbeResult> {
  if (!opts.apiUrl) return { queueDepth: null, error: "no fiery api url" };
  // Trim a trailing slash so we don't end up with `//live`.
  const base = trimTrailingSlashes(opts.apiUrl);
  const url = `${base}/live/api/v5/jobs?status=printing,spooling`;
  try {
    // The guarded fetch: never this machine or the stack's own containers, and the key does not follow a redirect elsewhere.
    const res = await outboundFetch(url, {
      allowShortNames: true,
      headers: {
        "api-key": opts.apiKey || "",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!res.ok) {
      return { queueDepth: null, error: `fiery http ${res.status}` };
    }
    const json = (await res.json()) as { items?: unknown[]; jobs?: unknown[] };
    const arr = Array.isArray(json.items)
      ? json.items
      : Array.isArray(json.jobs)
        ? json.jobs
        : null;
    if (!arr) {
      return { queueDepth: 0 };
    }
    return { queueDepth: arr.length };
  } catch (err) {
    return { queueDepth: null, error: outboundBlockedMessage(err) ?? ((err as Error).message || "fiery error") };
  }
}
