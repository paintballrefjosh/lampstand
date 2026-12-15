import { Injectable } from "@nestjs/common";
import { LOADBALANCER_KEYS, trimTrailingSlashes } from "@lampstand/shared";
import { outboundBlockedMessage, outboundFetch } from "../../net/outbound";
import { SettingsService } from "../../settings/settings.service";

/** The Cloudflare API. Only the factory's default uses it; tests pass another base URL to the constructor. */
export const CLOUDFLARE_API_URL = "https://api.cloudflare.com/client/v4";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

/**
 * not-configured: no token is stored. auth: Cloudflare refused the token. not-found: the zone or record is not there.
 * api: Cloudflare answered with an error. unreachable: no answer (timeout, DNS, TLS or the outbound guard).
 */
export type CloudflareErrorKind = "not-configured" | "auth" | "not-found" | "api" | "unreachable";

export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly kind: CloudflareErrorKind,
  ) {
    super(message);
    this.name = "CloudflareError";
  }
}

export interface CloudflareZone {
  id: string;
  name: string;
}

export interface CloudflareRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  ttl: number;
  comment: string | null;
}

export interface CloudflareRecordInput {
  type: "A" | "AAAA" | "CNAME" | "TXT";
  name: string;
  content: string;
  ttl?: number;
  comment?: string;
}

/** What the load balancer code needs from Cloudflare. A fake implements the same four methods in tests. */
export interface CloudflareApi {
  zoneFor(name: string): Promise<CloudflareZone>;
  listRecords(zoneId: string, filter?: { name?: string; type?: string }): Promise<CloudflareRecord[]>;
  createRecord(zoneId: string, input: CloudflareRecordInput): Promise<CloudflareRecord>;
  deleteRecord(zoneId: string, recordId: string): Promise<void>;
}

interface Envelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
  result_info?: { total_pages?: number };
}

/** Cloudflare's own sentence for a failure, without anything of ours. */
function cloudflareMessage(errors: { message?: string }[] | undefined, fallback: string): string {
  const text = (errors ?? [])
    .map((e) => (typeof e.message === "string" ? e.message : ""))
    .filter((m) => m !== "")
    .join("; ");
  return (text || fallback).slice(0, 300);
}

/**
 * A small client for the Cloudflare DNS API (docs/load-balancers.md, sections 6 and 7). Every call goes through
 * `outboundFetch`, so the outbound guard applies, and the token is only ever sent in the Authorization header. Errors
 * carry Cloudflare's message, never the request, so the token cannot end up in a log or an error page.
 */
export class CloudflareClient implements CloudflareApi {
  readonly #token: string;
  readonly #baseUrl: string;

  /**
   * `baseUrl` is for tests only (a fake Cloudflare on the LAN); the app always uses CLOUDFLARE_API_URL.
   */
  constructor(token: string, baseUrl: string = CLOUDFLARE_API_URL) {
    this.#token = token;
    this.#baseUrl = trimTrailingSlashes(baseUrl);
  }

  /** The zone that holds a name: the longest suffix of it that is a zone of this account. A "*." prefix is ignored. */
  async zoneFor(name: string): Promise<CloudflareZone> {
    const labels = name.trim().toLowerCase().replace(/\.$/, "").replace(/^\*\./, "").split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const candidate = labels.slice(i).join(".");
      const { result } = await this.call<CloudflareZone[]>("GET", "/zones", undefined, { name: candidate, per_page: "1" });
      const zone = (result ?? []).find((z) => z.name.toLowerCase() === candidate);
      if (zone) return { id: zone.id, name: zone.name.toLowerCase() };
    }
    throw new CloudflareError(`Cloudflare has no zone for ${name} (the token must be able to read that zone).`, "not-found");
  }

  async listRecords(zoneId: string, filter: { name?: string; type?: string } = {}): Promise<CloudflareRecord[]> {
    const out: CloudflareRecord[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const query: Record<string, string> = { per_page: "100", page: String(page) };
      if (filter.name) query.name = filter.name.toLowerCase();
      if (filter.type) query.type = filter.type;
      const { result, info } = await this.call<CloudflareRecord[]>("GET", `/zones/${encodeURIComponent(zoneId)}/dns_records`, undefined, query);
      out.push(...(result ?? []));
      if (!info?.total_pages || page >= info.total_pages) return out;
    }
    throw new CloudflareError("Cloudflare returned too many DNS records for this name to list.", "api");
  }

  async createRecord(zoneId: string, input: CloudflareRecordInput): Promise<CloudflareRecord> {
    const body: Record<string, unknown> = { type: input.type, name: input.name, content: input.content, ttl: input.ttl ?? 1 };
    if (input.comment) body.comment = input.comment;
    const { result } = await this.call<CloudflareRecord>("POST", `/zones/${encodeURIComponent(zoneId)}/dns_records`, body);
    if (!result) throw new CloudflareError("Cloudflare did not return the record it created.", "api");
    return result;
  }

  /** A record that is already gone is reported as not-found, so a caller can treat that as done. */
  async deleteRecord(zoneId: string, recordId: string): Promise<void> {
    await this.call<{ id: string }>("DELETE", `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`);
  }

  private async call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ): Promise<{ result: T | undefined; info: { total_pages?: number } | undefined }> {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : "";
    const url = `${this.#baseUrl}${path}${qs}`;
    let res: Response;
    try {
      res = await outboundFetch(url, {
        method,
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        maxRedirects: 0,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const blocked = outboundBlockedMessage(err);
      if (blocked) throw new CloudflareError(`Cloudflare is not reachable: ${blocked}`, "unreachable");
      const timedOut = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
      throw new CloudflareError(
        timedOut ? `Cloudflare did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.` : "Cloudflare is not reachable (network or TLS error).",
        "unreachable",
      );
    }
    let env: Envelope<T>;
    try {
      env = (await res.json()) as Envelope<T>;
    } catch {
      throw new CloudflareError(`Cloudflare answered HTTP ${res.status} without a readable reply.`, "api");
    }
    if (res.status === 401 || res.status === 403) {
      throw new CloudflareError("Cloudflare refused the API token (it needs Zone Read and DNS Edit on the zones used).", "auth");
    }
    if (res.status === 404) {
      throw new CloudflareError(cloudflareMessage(env.errors, "Not found at Cloudflare."), "not-found");
    }
    if (!res.ok || env.success === false) {
      throw new CloudflareError(cloudflareMessage(env.errors, `Cloudflare answered HTTP ${res.status}.`), "api");
    }
    return { result: env.result, info: env.result_info };
  }
}

/** The token is read from the settings table when a call needs it (never cached here, so a change takes effect at once). */
@Injectable()
export class CloudflareClientFactory {
  constructor(private readonly settings: SettingsService) {}

  async client(): Promise<CloudflareClient> {
    const token = await this.settings.get(LOADBALANCER_KEYS.cloudflareToken);
    if (typeof token !== "string" || token.trim() === "") {
      throw new CloudflareError("No Cloudflare API token is set. Add it under Load balancers > Settings.", "not-configured");
    }
    return new CloudflareClient(token.trim());
  }
}
