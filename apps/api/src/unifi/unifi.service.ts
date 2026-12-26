import { trimTrailingSlashes } from "@lampstand/shared";
import {
  Injectable,
  Inject,
  Logger,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { eq, inArray } from "drizzle-orm";
import { DB, type Db } from "../db/db.module";
import { unifiDeviceAcks, unifiDeviceViews } from "../db/schema";
import { checkDeviceProfile } from "../switch-models/check-profile";
import type { SetSwitchViewInput, CreateUnifiVouchersInput, UnifiCamera, UnifiCamerasReply, UnifiNetworkLike, UnifiProfileLike, UnifiVoucher } from "@lampstand/shared";
import { SettingsService } from "../settings/settings.service";
import { outboundBlockedMessage, outboundFetch } from "../net/outbound";

/** Normalize a MAC for storage/comparison — controllers report lowercase, but
 * be defensive about whatever the client echoes back into the ack URL. */
function normMac(mac: string): string {
  return mac.trim().toLowerCase();
}

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

/** A UniFi device's picture choice (see setDeviceView). */
export interface DeviceView {
  switchModelId: string | null;
  switchViewOff: boolean;
}

interface UnifiConfig {
  baseUrl: string;
  apiKey: string;
  siteId: string;
  verifyTls: boolean;
}

// UniFi rows are deeply nested and vary between firmware versions; we read only
// the handful of fields we aggregate over and ignore the rest.
interface UDevice {
  /** False for a device the controller has discovered but not adopted (a neighbor's, say). */
  adopted?: boolean;
  state?: number;
  mac?: string;
  name?: string;
  model?: string;
}
/**
 * Drops devices the controller has discovered but not adopted: they are not ours (often a neighbor's), so they must not
 * show up, count as offline or raise alerts. A record with no `adopted` field is kept.
 */
export function adoptedDevices<T>(raw: readonly T[]): T[] {
  return raw.filter((d) => (d as UDevice | null)?.adopted !== false);
}
interface UClient {
  is_wired?: boolean;
}

/**
 * A network/VLAN definition from the controller's `rest/networkconf` — the
 * authoritative source of LAN CIDRs the IPAM discovery feeds on. Returned close
 * to raw (only the fields IPAM needs); CIDR normalization/gateway extraction is
 * done by the IPAM discovery so this stays a thin pass-through.
 */
export interface UnifiNetwork {
  name: string;
  /** Raw controller value, e.g. "10.0.10.1/24" (host bits included). */
  ipSubnet: string | null;
  vlanId: number | null;
  purpose: string | null; // corporate | guest | vlan-only | wan | …
  enabled: boolean;
}

interface UNetworkConf {
  name?: string;
  ip_subnet?: string;
  vlan_enabled?: boolean;
  vlan?: number | string;
  enabled?: boolean;
  purpose?: string;
}

export interface UnifiSummary {
  configured: boolean;
  reachable: boolean;
  error: string | null;
  // `acked` counts currently-offline devices an operator has acknowledged; the
  // Network tab badge subtracts these so a known-down device stops nagging.
  devices: { total: number; online: number; offline: number; acked: number };
  clients: { total: number; wired: number; wireless: number };
}

// Requests are cheap but the controller can be slow or unreachable; cap every
// call so the Network page / dashboard tile / Test button never hang.
const REQUEST_TIMEOUT_MS = 8_000;

/**
 * undici's `fetch` reports transport failures as a generic `TypeError: fetch
 * failed` and hides the real reason on `.cause`. Unwrap it so the operator
 * sees the actionable error (self-signed cert, connection refused, DNS, …)
 * on the Network page and the Test button.
 */
function describeFetchError(err: unknown): Error {
  const blocked = outboundBlockedMessage(err);
  if (blocked) return new Error(blocked);
  const e = err as { message?: string; cause?: { code?: string; message?: string } };
  const cause = e?.cause;
  if (cause?.code === "DEPTH_ZERO_SELF_SIGNED_CERT" || cause?.code === "SELF_SIGNED_CERT_IN_CHAIN") {
    return new Error(
      "TLS certificate is self-signed. Turn off \"Verify TLS\" for this controller, or install a trusted cert.",
    );
  }
  if (cause?.code) return new Error(`${cause.code}${cause.message ? ` (${cause.message})` : ""}`);
  if (cause?.message) return new Error(cause.message);
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Read-only UniFi Network Application client. Settings (URL, API key, site,
 * verify-tls) live in the DB so an operator can rotate the key at runtime
 * without redeploying. We re-read on every request — values rarely change
 * and the cost is one settings table lookup.
 *
 * Auth: API keys introduced in UniFi Network 9.x sent as `X-API-Key`. The
 * controller exposes data at /proxy/network/api/s/<site>/stat/* on UniFi OS
 * devices (UDM family), or /api/s/<site>/stat/* on self-hosted Network apps.
 * We try the UniFi OS path first and fall back so a single setting works for
 * both deployments.
 */
@Injectable()
export class UnifiService {
  private readonly logger = new Logger(UnifiService.name);

  constructor(
    private readonly settings: SettingsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  /**
   * Given a freshly-fetched device list, (1) delete any ack whose device is now
   * online — an ack only covers the *current* offline episode, so recovery
   * clears it and a later re-offline counts again — then (2) return the set of
   * MACs that remain acknowledged. Runs on every controller read so recovery is
   * reconciled even when nobody is watching the live Network page. Never clears
   * on an empty/unreachable read (no device reports state===1, so nothing is
   * treated as recovered).
   */
  private async reconcileAcks(devices: UDevice[]): Promise<Set<string>> {
    const acks = await this.db.select({ mac: unifiDeviceAcks.mac }).from(unifiDeviceAcks);
    if (acks.length === 0) return new Set();
    const ackedMacs = new Set(acks.map((a) => a.mac));
    const recovered = devices
      .filter((d) => d.state === 1 && d.mac && ackedMacs.has(normMac(d.mac)))
      .map((d) => normMac(d.mac as string));
    if (recovered.length > 0) {
      await this.db.delete(unifiDeviceAcks).where(inArray(unifiDeviceAcks.mac, recovered));
      for (const mac of recovered) ackedMacs.delete(mac);
    }
    return ackedMacs;
  }

  /** Tag each raw device with an `acked` flag and its picture choice (`switchModelId`, `switchViewOff`) for the UI. */
  private async annotate(devices: unknown[], ackedMacs: Set<string>): Promise<unknown[]> {
    const views = devices.length > 0 ? await this.deviceViews() : new Map<string, DeviceView>();
    return devices.map((raw) => {
      const d = raw as UDevice;
      const mac = d.mac ? normMac(d.mac) : "";
      const view = views.get(mac);
      return {
        ...(raw as object),
        acked: !!(mac && ackedMacs.has(mac)),
        switchModelId: view?.switchModelId ?? null,
        switchViewOff: view?.switchViewOff ?? false,
      };
    });
  }

  /** Every saved picture choice, by normalized MAC. A device with no row is "automatic" (matched on its model text). */
  async deviceViews(): Promise<Map<string, DeviceView>> {
    const rows = await this.db
      .select({ mac: unifiDeviceViews.mac, switchModelId: unifiDeviceViews.switchModelId, switchViewOff: unifiDeviceViews.switchViewOff })
      .from(unifiDeviceViews);
    return new Map(rows.map((r) => [r.mac, { switchModelId: r.switchModelId ?? null, switchViewOff: r.switchViewOff }]));
  }

  /**
   * Choose which device profile draws a UniFi device's picture: "auto" (matched on the model text; the row is removed), a
   * profile, or "off". Kept by MAC because the device is not a row here; the controller need not be reachable, and nothing is
   * sent to it.
   */
  async setDeviceView(mac: string, input: SetSwitchViewInput): Promise<{ mac: string } & DeviceView> {
    const normalized = normMac(mac);
    if (!MAC_RE.test(normalized)) throw new BadRequestException("That is not a MAC address");
    if (input.mode === "auto") {
      await this.db.delete(unifiDeviceViews).where(eq(unifiDeviceViews.mac, normalized));
      return { mac: normalized, switchModelId: null, switchViewOff: false };
    }
    if (input.mode === "model") await checkDeviceProfile(this.db, input.modelId);
    const view: DeviceView = { switchModelId: input.mode === "model" ? input.modelId! : null, switchViewOff: input.mode === "off" };
    await this.db
      .insert(unifiDeviceViews)
      .values({ mac: normalized, ...view, updatedAt: new Date() })
      .onConflictDoUpdate({ target: unifiDeviceViews.mac, set: { ...view, updatedAt: new Date() } });
    return { mac: normalized, ...view };
  }

  private async config(): Promise<UnifiConfig | null> {
    const baseUrl = (await this.settings.get("unifi.controller_url")) as string | undefined;
    const apiKey = (await this.settings.get("unifi.api_key")) as string | undefined;
    const siteId = ((await this.settings.get("unifi.site_id")) as string | undefined) ?? "default";
    const verifyTls = ((await this.settings.get("unifi.verify_tls")) as boolean | undefined) ?? false;
    if (!baseUrl || !apiKey) return null;
    return { baseUrl: trimTrailingSlashes(baseUrl), apiKey, siteId, verifyTls };
  }

  /**
   * GET a UniFi Network API path. Tries `/proxy/network/api/...` (UniFi OS)
   * first; if that 404s falls back to `/api/...` (self-hosted controller).
   * The caller passes the path *after* the `api/` prefix — e.g.
   * `s/default/stat/device`.
   */
  private async apiGet(path: string): Promise<unknown> {
    const cfg = await this.config();
    if (!cfg) {
      throw new ServiceUnavailableException("UniFi controller is not configured");
    }
    return this.fetchWith(cfg, path);
  }

  /**
   * GET a UniFi Network API path against an explicit config. Split out from
   * `apiGet` so the Test-connection probe can exercise *unsaved* form values
   * without persisting them first. Tries the UniFi-OS path then falls back to
   * the self-hosted one, and bounds each attempt with a timeout.
   */
  private async fetchWith(cfg: UnifiConfig, path: string, post?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      "X-API-Key": cfg.apiKey,
      accept: "application/json",
      ...(post !== undefined ? { "content-type": "application/json" } : {}),
    };
    // Controllers ship a self-signed cert by default, so `verify_tls` is off unless the operator opts in. `outboundFetch`
    // scopes that to this request and refuses an address that is this machine, link-local or one of the stack's containers.
    const candidates = [
      `${cfg.baseUrl}/proxy/network/api/${path}`,
      `${cfg.baseUrl}/api/${path}`,
    ];
    let lastErr: unknown = null;
    for (const url of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await outboundFetch(url, {
          method: post !== undefined ? "POST" : "GET",
          headers,
          ...(post !== undefined ? { body: JSON.stringify(post) } : {}),
          verifyTls: cfg.verifyTls,
          allowShortNames: true,
          signal: controller.signal,
        });
        if (res.status === 404) continue;
        if (!res.ok) {
          throw new ServiceUnavailableException(`UniFi ${res.status} ${res.statusText}`);
        }
        const body = (await res.json()) as { data?: unknown };
        return body?.data ?? body;
      } catch (err) {
        lastErr =
          (err as Error)?.name === "AbortError"
            ? new Error(`timed out after ${REQUEST_TIMEOUT_MS}ms`)
            : describeFetchError(err);
        this.logger.debug(`UniFi ${post !== undefined ? "POST" : "GET"} ${url} failed: ${(lastErr as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new ServiceUnavailableException(
      `UniFi unreachable: ${lastErr instanceof Error ? lastErr.message : "unknown"}`,
    );
  }

  /** POST to a UniFi Network API path (same UniFi OS / self-hosted fallback as GET). Only the guest vouchers write. */
  private async apiPost(path: string, body: unknown): Promise<unknown> {
    const cfg = await this.config();
    if (!cfg) throw new ServiceUnavailableException("UniFi controller is not configured");
    return this.fetchWith(cfg, path, body);
  }

  // ---- UniFi Protect cameras (read-only) ----

  /** The cameras, while `unifi.protect_enabled` is on. Never throws: an unreachable Protect is reported in `error`. */
  async cameras(): Promise<UnifiCamerasReply> {
    if ((await this.settings.get("unifi.protect_enabled")) !== true) return { enabled: false, cameras: [], error: null };
    const cfg = await this.config();
    if (!cfg) return { enabled: true, cameras: [], error: "The UniFi controller is not configured." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await outboundFetch(`${cfg.baseUrl}/proxy/protect/integration/v1/cameras`, {
        headers: { "X-API-Key": cfg.apiKey, accept: "application/json" },
        verifyTls: cfg.verifyTls,
        allowShortNames: true,
        signal: controller.signal,
      });
      if (res.status === 404) return { enabled: true, cameras: [], error: "This console has no UniFi Protect (or its integration API is not available)." };
      if (!res.ok) return { enabled: true, cameras: [], error: `Protect answered ${res.status} ${res.statusText}` };
      const data = (await res.json()) as unknown;
      const list = Array.isArray(data) ? data : [];
      return { enabled: true, cameras: list.map(toCamera).sort((a, b) => a.name.localeCompare(b.name)), error: null };
    } catch (err) {
      const e = (err as Error)?.name === "AbortError" ? new Error(`timed out after ${REQUEST_TIMEOUT_MS}ms`) : describeFetchError(err);
      return { enabled: true, cameras: [], error: e.message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One still picture (JPEG) from a Protect camera, for Attendance's head counts (docs/attendance.md). Uses the Protect
   * integration API's snapshot route with the same key as the camera list; throws a message a person can act on.
   */
  async cameraSnapshot(cameraId: string): Promise<Buffer> {
    if ((await this.settings.get("unifi.protect_enabled")) !== true) throw new Error("UniFi Protect is switched off in the UniFi settings.");
    const cfg = await this.config();
    if (!cfg) throw new Error("The UniFi controller is not configured.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await outboundFetch(`${cfg.baseUrl}/proxy/protect/integration/v1/cameras/${encodeURIComponent(cameraId)}/snapshot?highQuality=true`, {
        headers: { "X-API-Key": cfg.apiKey, accept: "image/jpeg" },
        verifyTls: cfg.verifyTls,
        allowShortNames: true,
        signal: controller.signal,
      });
      if (res.status === 404) throw new Error("Protect has no snapshot for this camera (it may be gone, or this Protect version has no snapshot route: use the camera's RTSP address instead).");
      if (!res.ok) throw new Error(`Protect answered ${res.status} ${res.statusText}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length < 1000 || bytes.length > 12 * 1024 * 1024) throw new Error("Protect answered with something that is not a picture.");
      return bytes;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") throw new Error("Protect did not answer in time.");
      throw err instanceof Error ? err : describeFetchError(err);
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- guest Wi-Fi vouchers (the controller's hotspot) ----

  async vouchers(): Promise<UnifiVoucher[]> {
    const cfg = await this.config();
    if (!cfg) throw new ServiceUnavailableException("UniFi controller is not configured");
    const data = await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/stat/voucher`);
    return (Array.isArray(data) ? data : []).map(toVoucher).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Create `count` vouchers and return them. The controller answers with the batch's create_time only, so the new
   * vouchers are read back by it.
   */
  async createVouchers(input: CreateUnifiVouchersInput): Promise<UnifiVoucher[]> {
    const cfg = await this.config();
    if (!cfg) throw new ServiceUnavailableException("UniFi controller is not configured");
    const reply = await this.apiPost(`s/${encodeURIComponent(cfg.siteId)}/cmd/hotspot`, {
      cmd: "create-voucher",
      n: input.count,
      expire: input.minutes,
      quota: input.uses,
      note: input.note,
      ...(input.downKbps ? { down: input.downKbps } : {}),
      ...(input.upKbps ? { up: input.upKbps } : {}),
      ...(input.megabytes ? { bytes: input.megabytes } : {}),
    });
    const created = Array.isArray(reply) ? (reply[0] as { create_time?: number } | undefined)?.create_time : undefined;
    const all = await this.vouchers();
    if (created === undefined) return all.slice(0, input.count);
    const at = new Date(created * 1000).toISOString();
    return all.filter((v) => v.createdAt === at);
  }

  async revokeVoucher(id: string): Promise<void> {
    const cfg = await this.config();
    if (!cfg) throw new ServiceUnavailableException("UniFi controller is not configured");
    await this.apiPost(`s/${encodeURIComponent(cfg.siteId)}/cmd/hotspot`, { cmd: "delete-voucher", _id: id });
  }

  async devices(): Promise<unknown[]> {
    const cfg = await this.config();
    if (!cfg) return [];
    const data = await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/stat/device`);
    const raw = adoptedDevices(Array.isArray(data) ? data : []);
    const ackedMacs = await this.reconcileAcks(raw as UDevice[]);
    return await this.annotate(raw, ackedMacs);
  }

  async clients(): Promise<unknown[]> {
    const cfg = await this.config();
    if (!cfg) return [];
    const data = await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/stat/sta`);
    return Array.isArray(data) ? data : [];
  }

  /**
   * The controller's configured networks/VLANs (`rest/networkconf`) — the LAN
   * CIDRs the IPAM discovery derives scan ranges from. Always resolves; returns
   * `[]` when the controller is unconfigured or unreachable (IPAM discovery
   * treats UniFi as just one of several sources, so a miss is non-fatal).
   */
  async networks(): Promise<UnifiNetwork[]> {
    const cfg = await this.config();
    if (!cfg) return [];
    let data: unknown;
    try {
      data = await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/rest/networkconf`);
    } catch (err) {
      this.logger.debug(`UniFi networkconf failed: ${(err as Error).message}`);
      return [];
    }
    const rows = Array.isArray(data) ? (data as UNetworkConf[]) : [];
    return rows.map((n) => ({
      name: (n.name ?? "").trim() || "network",
      ipSubnet: typeof n.ip_subnet === "string" && n.ip_subnet.trim() ? n.ip_subnet.trim() : null,
      vlanId: n.vlan_enabled && n.vlan != null ? Number(n.vlan) || null : null,
      purpose: n.purpose ?? null,
      enabled: n.enabled !== false,
    }));
  }

  /**
   * The controller's networks as the controller stores them (`rest/networkconf`, with their ids), for the port sheet:
   * a port's profile names networks by id. Resolves to `null` when the controller cannot be asked (the sheet then says
   * the VLANs are unavailable instead of printing guesses); an unconfigured controller is also `null`.
   */
  async networkConfs(): Promise<UnifiNetworkLike[] | null> {
    return this.restList("rest/networkconf");
  }

  /** Switch port profiles (`rest/portconf`): each says which network a port is native on and which it tags. */
  async portProfiles(): Promise<UnifiProfileLike[] | null> {
    return this.restList("rest/portconf");
  }

  private async restList<T>(path: string): Promise<T[] | null> {
    const cfg = await this.config();
    if (!cfg) return null;
    try {
      const data = await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/${path}`);
      return Array.isArray(data) ? (data as T[]) : null;
    } catch (err) {
      this.logger.debug(`UniFi ${path} failed: ${(err as Error).message}`);
      return null;
    }
  }

  async health(): Promise<{ configured: boolean; reachable: boolean; error: string | null }> {
    const cfg = await this.config();
    if (!cfg) return { configured: false, reachable: false, error: null };
    try {
      await this.apiGet(`s/${encodeURIComponent(cfg.siteId)}/stat/health`);
      return { configured: true, reachable: true, error: null };
    } catch (err) {
      return { configured: true, reachable: false, error: (err as Error).message };
    }
  }

  /**
   * Full view the Network tab renders: connection health plus the raw device
   * and client lists. Two controller round-trips. Always resolves — on failure
   * the health block carries the reason and the lists come back empty. Used by
   * the realtime poller to push a complete snapshot to subscribers.
   */
  async snapshot(): Promise<{
    health: { configured: boolean; reachable: boolean; error: string | null };
    devices: unknown[];
    clients: unknown[];
  }> {
    const cfg = await this.config();
    if (!cfg) {
      return { health: { configured: false, reachable: false, error: null }, devices: [], clients: [] };
    }
    try {
      const site = encodeURIComponent(cfg.siteId);
      const [rawDevices, rawClients] = await Promise.all([
        this.fetchWith(cfg, `s/${site}/stat/device`),
        this.fetchWith(cfg, `s/${site}/stat/sta`),
      ]);
      const devices = adoptedDevices(Array.isArray(rawDevices) ? rawDevices : []);
      const ackedMacs = await this.reconcileAcks(devices as UDevice[]);
      return {
        health: { configured: true, reachable: true, error: null },
        devices: await this.annotate(devices, ackedMacs),
        clients: Array.isArray(rawClients) ? rawClients : [],
      };
    } catch (err) {
      return {
        health: { configured: true, reachable: false, error: (err as Error).message },
        devices: [],
        clients: [],
      };
    }
  }

  /**
   * Aggregate device/client counts for the dashboard tile. One round-trip per
   * list; always resolves so the tile can render a "not configured" /
   * "unreachable" state without throwing.
   */
  async summary(): Promise<UnifiSummary> {
    const empty = {
      devices: { total: 0, online: 0, offline: 0, acked: 0 },
      clients: { total: 0, wired: 0, wireless: 0 },
    };
    const cfg = await this.config();
    if (!cfg) return { configured: false, reachable: false, error: null, ...empty };
    try {
      const site = encodeURIComponent(cfg.siteId);
      const [rawDevices, rawClients] = await Promise.all([
        this.fetchWith(cfg, `s/${site}/stat/device`),
        this.fetchWith(cfg, `s/${site}/stat/sta`),
      ]);
      const devices = adoptedDevices((Array.isArray(rawDevices) ? rawDevices : []) as UDevice[]);
      const clients = (Array.isArray(rawClients) ? rawClients : []) as UClient[];
      const ackedMacs = await this.reconcileAcks(devices);
      const online = devices.filter((d) => d.state === 1).length;
      // Offline devices the operator has acknowledged — excluded from the tab badge.
      const acked = devices.filter(
        (d) => d.state !== 1 && d.mac && ackedMacs.has(normMac(d.mac)),
      ).length;
      const wired = clients.filter((c) => c.is_wired).length;
      return {
        configured: true,
        reachable: true,
        error: null,
        devices: { total: devices.length, online, offline: devices.length - online, acked },
        clients: { total: clients.length, wired, wireless: clients.length - wired },
      };
    } catch (err) {
      return { configured: true, reachable: false, error: (err as Error).message, ...empty };
    }
  }

  /**
   * Connection probe for the admin settings "Test" button. Any field left
   * undefined in `overrides` falls back to the saved settings so a partially
   * filled form (e.g. URL changed but API key left as "(unchanged)") still
   * gets a realistic test. Always resolves — never throws — so the UI can
   * surface the message verbatim.
   */
  async testConnection(overrides: {
    baseUrl?: string;
    apiKey?: string;
    siteId?: string;
    verifyTls?: boolean;
  }): Promise<{ ok: boolean; message: string }> {
    const stored = await this.config();
    const baseUrl = trimTrailingSlashes(overrides.baseUrl?.trim() || stored?.baseUrl || "");
    // Empty string means the masked API-key input was left blank — fall back to
    // whatever's saved (the form shows "(unchanged)" for this).
    const apiKey = overrides.apiKey || stored?.apiKey || "";
    const siteId = overrides.siteId?.trim() || stored?.siteId || "default";
    const verifyTls =
      typeof overrides.verifyTls === "boolean" ? overrides.verifyTls : stored?.verifyTls ?? false;
    if (!baseUrl) return { ok: false, message: "Controller URL is required" };
    if (!apiKey) return { ok: false, message: "API key is required" };
    // The saved key only ever goes to the saved controller, or testing another address would hand it over.
    if (!overrides.apiKey && baseUrl !== trimTrailingSlashes(stored?.baseUrl ?? ""))
      return { ok: false, message: "Enter the API key to test a different controller; the saved one is only sent to the saved address." };
    try {
      await this.fetchWith(
        { baseUrl, apiKey, siteId, verifyTls },
        `s/${encodeURIComponent(siteId)}/stat/health`,
      );
      return { ok: true, message: `Connected to ${baseUrl} (site "${siteId}")` };
    } catch (err) {
      return { ok: false, message: (err as Error).message || String(err) };
    }
  }

  /**
   * Acknowledge a currently-offline device so it stops counting toward the
   * Network tab problem badge. Refuses to ack an online device (there's nothing
   * to acknowledge, and reconciliation would drop it on the next read anyway).
   * Upserts so re-acking just refreshes who/when.
   */
  async ackDevice(mac: string, userId: string | null): Promise<{ mac: string; acked: boolean }> {
    const normalized = normMac(mac);
    if (!normalized) throw new BadRequestException("mac is required");
    const devices = (await this.devices()) as UDevice[];
    const dev = devices.find((d) => d.mac && normMac(d.mac) === normalized);
    if (!dev) throw new NotFoundException("Device not found");
    if (dev.state === 1) throw new BadRequestException("Device is online; nothing to acknowledge");
    const name = dev.name || dev.model || normalized;
    await this.db
      .insert(unifiDeviceAcks)
      .values({ mac: normalized, deviceName: name, ackedByUserId: userId, ackedAt: new Date() })
      .onConflictDoUpdate({
        target: unifiDeviceAcks.mac,
        set: { deviceName: name, ackedByUserId: userId, ackedAt: new Date() },
      });
    return { mac: normalized, acked: true };
  }

  /** Clear an ack (device counts again immediately). Idempotent. */
  async unackDevice(mac: string): Promise<{ mac: string; acked: boolean }> {
    const normalized = normMac(mac);
    if (!normalized) throw new BadRequestException("mac is required");
    await this.db.delete(unifiDeviceAcks).where(eq(unifiDeviceAcks.mac, normalized));
    return { mac: normalized, acked: false };
  }
}

/** One controller voucher, in plain fields. The code is shown as the controller prints it: 12345-67890. */
export function toVoucher(raw: unknown): UnifiVoucher {
  const v = raw as {
    _id?: string;
    code?: string;
    note?: string;
    create_time?: number;
    duration?: number;
    quota?: number;
    used?: number;
    status?: string;
    status_expires?: number;
    qos_rate_max_down?: number;
    qos_rate_max_up?: number;
    qos_usage_quota?: number;
  };
  const code = String(v.code ?? "");
  return {
    id: String(v._id ?? ""),
    code: /^\d{10}$/.test(code) ? `${code.slice(0, 5)}-${code.slice(5)}` : code,
    note: v.note ?? "",
    createdAt: new Date((v.create_time ?? 0) * 1000).toISOString(),
    minutes: v.duration ?? 0,
    uses: v.quota ?? 0,
    used: v.used ?? 0,
    status: v.status ?? "",
    expiresAt: v.status_expires ? new Date(v.status_expires * 1000).toISOString() : null,
    downKbps: v.qos_rate_max_down ?? null,
    upKbps: v.qos_rate_max_up ?? null,
    megabytes: v.qos_usage_quota ?? null,
  };
}

/** One Protect camera, in plain fields. */
export function toCamera(raw: unknown): UnifiCamera {
  const c = raw as { id?: string; name?: string; state?: string; mac?: string; modelKey?: string; marketName?: string; type?: string };
  const state = String(c.state ?? "UNKNOWN").toUpperCase();
  return {
    id: String(c.id ?? ""),
    name: c.name || c.marketName || c.mac || "Camera",
    state,
    online: state === "CONNECTED",
    mac: c.mac ?? null,
    model: c.marketName ?? c.type ?? c.modelKey ?? null,
  };
}
