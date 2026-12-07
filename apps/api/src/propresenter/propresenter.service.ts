import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import {
  PROPRESENTER_MAX_CUES,
  PROPRESENTER_UUID,
  contactHostProblem,
  parseProPresenterTimers,
  propresenterActivePlaylist,
  propresenterDeck,
  propresenterItemDeck,
  propresenterPlaylist,
  propresenterPlaylists,
  propresenterSlideIndex,
  type ProPresenterActivePlaylist,
  type ProPresenterDeck,
  type ProPresenterPlaylist,
  type ProPresenterPlaylistNode,
  type ProPresenterPosition,
  type SignageLiveTimers,
} from "@lampstand/shared";
import { SettingsService } from "../settings/settings.service";
import { outboundBlockedMessage, outboundFetch } from "../net/outbound";

/** The URL for one call, or null when the host is not a plain host name or address (a path or fragment in it would choose where the call goes). */
export function propresenterUrl(host: string, port: number, path: string): string | null {
  const h = host.trim();
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(h) || contactHostProblem(h, { allowShortNames: true })) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://${h}:${port}${path}`;
}

/** Every layer `/v1/clear/layer/{layer}` accepts. "Clear output" clears each, whatever clear groups the operator has set up. */
export const PROPRESENTER_LAYERS = ["audio", "props", "messages", "announcements", "slide", "media", "video_input"] as const;

const THUMBNAIL_WIDTH = 400;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

interface PpConfig {
  host: string;
  port: number;
  password: string;
}

/**
 * ProPresenter 7 HTTP API client. PP7 exposes a REST API on the
 * "Network → Enable Network" port (default 1025). Optional password sent as
 * Basic auth (username left empty).
 *
 * Endpoints used:
 *   GET  /v1/status/slide                — current slide info
 *   GET  /v1/presentation/active         — active presentation
 *   GET  /v1/presentation/slide_index    — which cue is showing
 *   GET  /v1/presentation/{uuid}/thumbnail/{index} — a slide's picture
 *   GET  /v1/presentation/active/{index}/trigger   — show a slide
 *   GET  /v1/timers/current              — timers and whether each runs (Signage live feed)
 *   GET  /v1/trigger/next                — advance one slide
 *   GET  /v1/trigger/previous            — back one slide
 *   GET  /v1/clear/layer/{layer}         — clear one output layer (there is no "all")
 *
 * The commands are GETs in ProPresenter's API (openapi.propresenter.com), so a "read" method does not mean harmless.
 *
 * Settings are re-read on every request so an operator can change the host
 * mid-session without restarting the API.
 */
@Injectable()
export class PropresenterService {
  private readonly logger = new Logger(PropresenterService.name);

  constructor(private readonly settings: SettingsService) {}

  private async config(): Promise<PpConfig | null> {
    const host = (await this.settings.get("propresenter.host")) as string | undefined;
    const portRaw = await this.settings.get("propresenter.port");
    const password = ((await this.settings.get("propresenter.password")) as string | undefined) ?? "";
    const port = typeof portRaw === "number" ? portRaw : parseInt(String(portRaw ?? "1025"), 10);
    if (!host) return null;
    return { host, port: Number.isFinite(port) ? port : 1025, password };
  }

  private async request<T = unknown>(
    method: "GET" | "POST",
    path: string,
    read?: (res: Response) => Promise<T>,
  ): Promise<T> {
    const cfg = await this.config();
    if (!cfg) {
      throw new ServiceUnavailableException("ProPresenter is not configured");
    }
    const url = propresenterUrl(cfg.host, cfg.port, path);
    if (!url) throw new ServiceUnavailableException("The ProPresenter host or port in the settings is not valid");
    const headers: Record<string, string> = { accept: read ? "image/*" : "application/json" };
    if (cfg.password) {
      headers["authorization"] = `Basic ${Buffer.from(`:${cfg.password}`).toString("base64")}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await outboundFetch(url, { method, headers, signal: controller.signal, allowShortNames: true });
      if (!res.ok) {
        throw new ServiceUnavailableException(`ProPresenter ${res.status} ${res.statusText}`);
      }
      if (read) return await read(res);
      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("application/json")) return (await res.json()) as T;
      return (await res.text()) as unknown as T;
    } catch (err) {
      // ProPresenter answered and said no: not the same as not reaching it.
      if (err instanceof ServiceUnavailableException) throw err;
      if ((err as { name?: string }).name === "AbortError") {
        throw new ServiceUnavailableException("ProPresenter timed out");
      }
      this.logger.debug(`ProPresenter ${method} ${path} failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        `ProPresenter unreachable: ${outboundBlockedMessage(err) ?? (err as Error).message}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Connection probe used by the admin settings page's "Test" button. Any
   * field left undefined in `overrides` falls back to the saved settings so
   * a partially-typed form (e.g. host changed but password left as
   * "(unchanged)") still gets a realistic test. Always resolves — never
   * throws — so the UI can surface the message verbatim.
   */
  async testConnection(overrides: {
    host?: string;
    port?: number;
    password?: string;
  }): Promise<{ ok: boolean; message: string }> {
    const stored = await this.config();
    const host = overrides.host?.trim() || stored?.host || "";
    const port =
      typeof overrides.port === "number" && Number.isFinite(overrides.port)
        ? overrides.port
        : stored?.port ?? 1025;
    // Empty string means "the form's secret input was left blank" — fall back
    // to whatever's saved (the form shows "(unchanged)" placeholder for this).
    const password = overrides.password || stored?.password || "";
    if (!host) return { ok: false, message: "Host is required" };
    const url = propresenterUrl(host, port, "/version");
    if (!url) return { ok: false, message: "Enter just the host name or address (no http://, port or path), and a port from 1 to 65535." };
    const headers: Record<string, string> = { accept: "application/json" };
    if (password) {
      headers["authorization"] = `Basic ${Buffer.from(`:${password}`).toString("base64")}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await outboundFetch(url, { method: "GET", headers, signal: controller.signal, allowShortNames: true });
      if (!res.ok) {
        return { ok: false, message: `Connected, but server returned HTTP ${res.status} ${res.statusText}` };
      }
      let detail = "";
      try {
        const body = (await res.json()) as { name?: string; version?: string };
        if (body && (body.name || body.version)) {
          detail = ` — ${body.name ?? "ProPresenter"}${body.version ? ` ${body.version}` : ""}`;
        }
      } catch {
        /* version body isn't JSON in some PP versions; the 200 alone is fine */
      }
      return { ok: true, message: `Connected to ${host}:${port}${detail}` };
    } catch (err) {
      const e = err as { name?: string; message?: string };
      if (e.name === "AbortError") return { ok: false, message: "Connection timed out" };
      return { ok: false, message: outboundBlockedMessage(err) ?? (e.message || String(err)) };
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<{ configured: boolean; reachable: boolean; error: string | null }> {
    const cfg = await this.config();
    if (!cfg) return { configured: false, reachable: false, error: null };
    try {
      // Probing /version is the lightest call; it's the canonical "is the
      // remote API alive" endpoint and doesn't depend on a presentation
      // being open.
      await this.request("GET", "/version");
      return { configured: true, reachable: true, error: null };
    } catch (err) {
      return { configured: true, reachable: false, error: (err as Error).message };
    }
  }

  async status(): Promise<{
    slide: unknown | null;
    presentation: unknown | null;
  }> {
    const [slide, presentation] = await Promise.allSettled([
      this.request("GET", "/v1/status/slide"),
      this.request("GET", "/v1/presentation/active"),
    ]);
    return {
      slide: slide.status === "fulfilled" ? slide.value : null,
      presentation: presentation.status === "fulfilled" ? presentation.value : null,
    };
  }

  /** The active presentation's slides in the order they play, or null when nothing is active. */
  async deck(): Promise<ProPresenterDeck | null> {
    return (await this.playing()).deck;
  }

  private async playing() {
    const [active, slideIndex, playlist] = await Promise.all([
      this.request("GET", "/v1/presentation/active"),
      this.request("GET", "/v1/presentation/slide_index"),
      // undefined = could not be asked: the slides can still be listed, but not clicked.
      this.request("GET", "/v1/playlist/active").catch(() => undefined),
    ]);
    return { deck: propresenterDeck(active, slideIndex, playlist), position: propresenterSlideIndex(slideIndex), playlistKnown: playlist !== undefined };
  }

  /** Asked every second by an open page, so it is one small call that also answers "is it there?". Never throws. */
  async position(): Promise<ProPresenterPosition> {
    const none = { presentationUuid: null, index: null, totalCues: null };
    if (!(await this.config())) return { configured: false, reachable: false, error: null, ...none };
    try {
      return { configured: true, reachable: true, error: null, ...propresenterSlideIndex(await this.request("GET", "/v1/presentation/slide_index")) };
    } catch (err) {
      return { configured: true, reachable: false, error: (err as Error).message, ...none };
    }
  }

  async thumbnail(uuid: string, index: number): Promise<{ data: Buffer; type: string }> {
    if (!PROPRESENTER_UUID.test(uuid) || !Number.isInteger(index) || index < 0 || index >= PROPRESENTER_MAX_CUES) throw new NotFoundException("No such slide");
    return this.request("GET", `/v1/presentation/${uuid}/thumbnail/${index}?quality=${THUMBNAIL_WIDTH}`, async (res) => {
      const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
      // Passed on to browsers from our own origin: only ever a picture.
      if (type !== "image/jpeg" && type !== "image/png") throw new ServiceUnavailableException("ProPresenter did not answer with a picture");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > MAX_THUMBNAIL_BYTES) throw new ServiceUnavailableException("The slide picture is too large");
        chunks.push(Buffer.from(chunk));
      }
      return { data: Buffer.concat(chunks), type };
    });
  }

  /**
   * Show a slide of the active presentation. Refused while it plays from a playlist: every cue trigger in ProPresenter's API
   * switches to the library copy, losing the playlist and its arrangement. Also refused unless it is still the presentation,
   * with the same slides in the same order, as the person clicked in, and ProPresenter counts as many: otherwise the same
   * number would show something else.
   */
  async triggerCue(uuid: string, index: number, version: string): Promise<{ ok: true }> {
    const { deck, position, playlistKnown } = await this.playing();
    if (!deck || deck.uuid !== uuid) throw new ConflictException("ProPresenter has moved to another presentation, so nothing was sent.");
    if (deck.version !== version || index >= deck.cues.length) throw new ConflictException("The slides have changed in ProPresenter, so nothing was sent.");
    if (!playlistKnown) throw new ConflictException("ProPresenter did not say whether a playlist is playing, so nothing was sent.");
    if (deck.playlist !== null) throw new ConflictException("ProPresenter is playing from a playlist, which a slide click would leave, so nothing was sent.");
    if (position.presentationUuid === uuid && position.totalCues !== null && position.totalCues !== deck.cues.length) {
      throw new ConflictException("ProPresenter counts a different number of slides, so nothing was sent.");
    }
    return this.command(`/v1/presentation/active/${index}/trigger`);
  }

  /** Every playlist, folders nested (read only). Never sends a command. */
  async playlists(): Promise<ProPresenterPlaylistNode[]> {
    return propresenterPlaylists(await this.request("GET", "/v1/playlists"));
  }

  async playlist(uuid: string): Promise<ProPresenterPlaylist> {
    if (!PROPRESENTER_UUID.test(uuid)) throw new NotFoundException("No such playlist");
    const p = propresenterPlaylist(await this.request("GET", `/v1/playlist/${uuid}`));
    if (!p) throw new ServiceUnavailableException("ProPresenter did not answer with a playlist");
    return p;
  }

  /** Where the playing presentation sits in its playlist. Never throws (a page polls it). */
  async activePlaylist(): Promise<ProPresenterActivePlaylist> {
    const none = { playlistUuid: null, itemUuid: null, itemIndex: null };
    if (!(await this.config())) return { configured: false, reachable: false, ...none };
    try {
      return { configured: true, reachable: true, ...propresenterActivePlaylist(await this.request("GET", "/v1/playlist/active")) };
    } catch {
      return { configured: true, reachable: false, ...none };
    }
  }

  /** The slides of one presentation item of a playlist, in the arrangement the item plays. */
  async playlistItemDeck(playlistUuid: string, index: number): Promise<ProPresenterDeck | null> {
    const pl = await this.playlist(playlistUuid);
    const item = pl.items.find((i) => i.index === index);
    if (!item) throw new NotFoundException("No such item");
    if (!item.presentationUuid) return null;
    return propresenterItemDeck(await this.request("GET", `/v1/presentation/${item.presentationUuid}`), item, pl.name);
  }

  /** Every timer and its state. Never throws: the answer says why there is none. */
  async timers(): Promise<SignageLiveTimers> {
    if (!(await this.config())) return { configured: false, reachable: false, error: null, timers: [] };
    try {
      const timers = parseProPresenterTimers(await this.request("GET", "/v1/timers/current"));
      if (!timers) return { configured: true, reachable: false, error: "ProPresenter did not answer with a list of timers", timers: [] };
      return { configured: true, reachable: true, error: null, timers };
    } catch (err) {
      return { configured: true, reachable: false, error: (err as Error).message, timers: [] };
    }
  }

  next() {
    return this.command("/v1/trigger/next");
  }
  previous() {
    return this.command("/v1/trigger/previous");
  }
  async clearAll(): Promise<{ ok: true }> {
    await Promise.all(PROPRESENTER_LAYERS.map((layer) => this.request("GET", `/v1/clear/layer/${layer}`)));
    return { ok: true };
  }

  /** ProPresenter answers a command with an empty 204. */
  private async command(path: string): Promise<{ ok: true }> {
    await this.request("GET", path);
    return { ok: true };
  }
}
