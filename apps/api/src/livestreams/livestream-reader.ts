import { spawn } from "node:child_process";
import {
  ffmpegMissingStream,
  livestreamFfmpegArgs,
  livestreamFfmpegAudioArgs,
  manifestLiveState,
  parseFfmpegAnalysis,
  pickStreams,
  twitchLogin,
  ytdlpLiveInfo,
  ytdlpOffline,
  type LivestreamSample,
  type PickedStreams,
  type YtdlpInfo,
} from "@lampstand/shared";
import { livestreamProxyUrl } from "../net/guarded-proxy";
import { OutboundBlockedError, assertOutboundHost, outboundBlockedMessage, outboundFetch } from "../net/outbound";

/**
 * Everything that reaches outside the API for a livestream (docs/livestreams.md): yt-dlp for a platform's page, a plain
 * fetch for a stream link, ffmpeg for a sample, and the platforms' own APIs. The decisions are pure functions in
 * `schemas/livestream.ts`; this file only runs things. The two programs get an argument array (never a shell), an
 * empty environment, a clock and a cap on what they may print, and connect only through the API's guarded proxy
 * (`net/guarded-proxy.ts`), which judges every connection they make: redirects, playlist entries and names alike.
 */

const YTDLP = process.env.YTDLP_PATH || "/opt/ytdlp/bin/yt-dlp";
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const API_TIMEOUT_MS = 10_000;
const MANIFEST_MAX_BYTES = 2 * 1024 * 1024;

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
}

/** Run a program with nothing from the API's environment (no secrets), killed at `timeoutMs`, output capped. */
export function runProgram(cmd: string, args: string[], opts: { timeoutMs: number; maxStdout: number }): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8" }, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let outBytes = 0;
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      outBytes += d.length;
      if (outBytes > opts.maxStdout) child.kill("SIGKILL");
      else out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      // Keep the end: ffmpeg's summary (loudness, per-channel levels) is printed last.
      stderr += d.toString("utf8");
      if (stderr.length > 400_000) stderr = stderr.slice(-300_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: String(err.message), timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr, timedOut });
    });
  });
}

export class StreamReadError extends Error {}

const PROXY_DOWN = "The dashboard's guard for stream connections is not running, so the stream was not read.";

/** The guarded proxy's address, or null when it cannot start: then nothing is run (never unguarded). */
async function proxyOrNull(): Promise<string | null> {
  try {
    return await livestreamProxyUrl();
  } catch {
    return null;
  }
}

/**
 * Refuse a link whose host is this machine, link-local (cloud metadata), one of the stack's containers, or a name that
 * resolves to one. A private LAN address is allowed: an encoder's own HLS output lives there. This is the check for the
 * programs that connect for themselves (yt-dlp, ffmpeg); the playlist fetch below goes through `outboundFetch`, which
 * checks the address it actually connects to.
 */
export async function assertFetchableHost(url: string): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new StreamReadError("That is not a web address.");
  }
  try {
    await assertOutboundHost(host);
  } catch (err) {
    throw new StreamReadError(err instanceof OutboundBlockedError ? "That address is not allowed." : `${host} could not be found (DNS).`);
  }
}

export interface StatusReading {
  live: boolean | null;
  viewers: number | null;
  title: string | null;
  startedAt: Date | null;
  source: "api" | "page" | "link";
  /** What to sample when it is live; null when only the platform's API could say (a private Facebook stream). */
  picked: PickedStreams | null;
  /** Set when the reading failed (live is then null). */
  error: string | null;
  /** The platform's video id when it has one (YouTube), for the API's viewer count. */
  videoId: string | null;
}

/** A link to a playlist itself (HLS or DASH), rather than a page a platform shows it on. */
export function looksLikeManifest(url: string): boolean {
  try {
    return /\.(m3u8|mpd)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * The id in a Resi web player link (https://control.resi.io/webplayer/video.html?id=...), or null for any other address.
 * That page is a script shell with nothing for yt-dlp to read; the stream's playlist is found through Resi's player API.
 */
export function resiPlayerId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname !== "resi.io" && !u.hostname.endsWith(".resi.io")) return null;
    const id = u.searchParams.get("id");
    return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The HLS playlist of what a Resi web player is showing now (its latest event); an event that is not running answers 404 at the playlist. */
export async function resolveResiPlayer(id: string): Promise<string> {
  let res: Response;
  try {
    res = await guardedFetch(`https://webevents.resi.io/api/v1/eventprofiles/latest/${id}`, { headers: { Accept: "application/json" } });
  } catch (err) {
    throw new StreamReadError(err instanceof StreamReadError ? err.message : `Resi could not be reached (${(err as Error).name === "TimeoutError" ? "no answer" : (err as Error).message}).`);
  }
  if (res.status === 404) throw new StreamReadError("Resi does not know that web player link (check the id in it).");
  if (!res.ok) throw new StreamReadError(`Resi answered HTTP ${res.status}.`);
  let body: { cloud?: { hlsUrl?: string } };
  try {
    body = JSON.parse(await readCapped(res, MANIFEST_MAX_BYTES)) as { cloud?: { hlsUrl?: string } };
  } catch {
    throw new StreamReadError("Resi's answer could not be read.");
  }
  const hls = body.cloud?.hlsUrl;
  if (!hls) throw new StreamReadError("Resi gave no stream link for that web player.");
  return hls;
}

/** yt-dlp on a page: is it live, and which streams carry it. "Not live yet" is an answer, not a failure. */
export async function readPage(url: string): Promise<StatusReading> {
  await assertFetchableHost(url);
  const base = { viewers: null, title: null, startedAt: null, source: "page" as const, picked: null, videoId: null };
  const proxy = await proxyOrNull();
  if (!proxy) return { ...base, live: null, error: PROXY_DOWN };
  const r = await runProgram(
    YTDLP,
    ["--ignore-config", "--no-cache-dir", "--no-playlist", "--js-runtimes", "node", "--no-warnings", "--socket-timeout", "15", "--proxy", proxy, "-J", "--", url],
    { timeoutMs: 90_000, maxStdout: 32 * 1024 * 1024 },
  );
  if (r.timedOut) return { ...base, live: null, error: "Reading the page took too long." };
  if (r.code !== 0) {
    const off = ytdlpOffline(r.stderr);
    return off.offline ? { ...base, live: false, error: null } : { ...base, live: null, error: off.message };
  }
  let info: YtdlpInfo;
  try {
    info = JSON.parse(r.stdout.toString("utf8")) as YtdlpInfo;
  } catch {
    return { ...base, live: null, error: "yt-dlp gave an answer that could not be read." };
  }
  const { live, entry } = ytdlpLiveInfo(info);
  const ts = entry.release_timestamp ?? entry.timestamp ?? null;
  return {
    live,
    viewers: typeof entry.concurrent_view_count === "number" ? entry.concurrent_view_count : null,
    title: entry.title ?? null,
    startedAt: live && ts ? new Date(ts * 1000) : null,
    source: "page",
    picked: live ? pickStreams(entry) : null,
    error: null,
    videoId: entry.id ?? null,
  };
}

/** GET with a time limit, following at most three redirects, each target's host checked first and the connection pinned to what DNS said. */
async function guardedFetch(url: string, init: RequestInit = {}): Promise<Response & { finalUrl?: string }> {
  try {
    const res = await outboundFetch(url, { ...init, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    return Object.assign(res, { finalUrl: res.url || url });
  } catch (err) {
    const blocked = outboundBlockedMessage(err);
    if (blocked) throw new StreamReadError("That address is not allowed.");
    throw err;
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new StreamReadError("The playlist is too large to be a stream's.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A stream link (HLS or DASH): live while the playlist lists segments and is not finished. 404/410 = off. */
export async function readLink(url: string): Promise<StatusReading> {
  const base = { viewers: null, title: null, startedAt: null, source: "link" as const, picked: null, videoId: null };
  let res: Response & { finalUrl?: string };
  try {
    res = await guardedFetch(url);
  } catch (err) {
    return { ...base, live: null, error: err instanceof StreamReadError ? err.message : `The link could not be reached (${(err as Error).name === "TimeoutError" ? "no answer" : (err as Error).message}).` };
  }
  // Most streaming services answer 404 (or 410) for a stream that is not running.
  if (res.status === 404 || res.status === 410) return { ...base, live: false, error: null };
  if (!res.ok) return { ...base, live: null, error: `The link answered HTTP ${res.status}.` };
  let text: string;
  try {
    text = await readCapped(res, MANIFEST_MAX_BYTES);
  } catch (err) {
    return { ...base, live: null, error: (err as Error).message };
  }
  const state = manifestLiveState(text);
  if (state.kind === "unknown") return { ...base, live: null, error: "The link is not an HLS (.m3u8) or DASH (.mpd) playlist." };
  const finalUrl = res.finalUrl ?? url;
  // A master playlist: sample its first variant (the services list the smallest or the default first).
  const videoUrl = state.variant ? new URL(state.variant, finalUrl).toString() : finalUrl;
  return { ...base, live: state.live, picked: state.live ? { videoUrl, audioUrl: state.audio ? new URL(state.audio, finalUrl).toString() : null, headers: null, bitrate: state.bandwidth } : null, error: null };
}

export interface SampleResult {
  sample: LivestreamSample | null;
  jpeg: Buffer | null;
  error: string | null;
}

/** ffmpeg on the picked streams for `seconds`; a second try without sound when the stream turned out to have none. */
export async function sampleStream(picked: PickedStreams, seconds: number, silenceDb: number): Promise<SampleResult> {
  for (const url of [picked.videoUrl, picked.audioUrl].filter((u): u is string => !!u)) {
    try {
      await assertFetchableHost(url);
    } catch (err) {
      return { sample: null, jpeg: null, error: (err as Error).message };
    }
  }
  const proxy = await proxyOrNull();
  if (!proxy) return { sample: null, jpeg: null, error: PROXY_DOWN };
  const timeoutMs = seconds * 4_000 + 45_000;
  const opts = { timeoutMs, maxStdout: 2 * 1024 * 1024 };
  let r = await runProgram(FFMPEG, livestreamFfmpegArgs({ ...picked, seconds, silenceDb, proxy }), opts);
  if (r.code !== 0 && ffmpegMissingStream(r.stderr) === "audio") {
    r = await runProgram(FFMPEG, livestreamFfmpegArgs({ ...picked, seconds, silenceDb, withAudio: false, proxy }), opts);
  }
  if (r.timedOut) return { sample: null, jpeg: null, error: "Reading the stream took too long." };
  if (r.code !== 0) {
    if (ffmpegMissingStream(r.stderr) === "video") {
      // Sound only (a radio-style stream): measure the sound, and the sample says "no picture".
      const a = await runProgram(FFMPEG, livestreamFfmpegAudioArgs({ url: picked.audioUrl ?? picked.videoUrl, headers: picked.headers, seconds, silenceDb, proxy }), opts);
      if (a.code === 0) return { sample: { ...parseFfmpegAnalysis(a.stderr, seconds), bitrate: picked.bitrate }, jpeg: null, error: null };
    }
    const last = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? "";
    // ffmpeg's last line can carry the stream's address (with its token): say only what went wrong.
    const said = last.replace(/https?:\/\/\S+/g, "<link>").slice(0, 200);
    return { sample: null, jpeg: null, error: `The stream could not be read${said ? `: ${said}` : "."}` };
  }
  const sample = parseFfmpegAnalysis(r.stderr, seconds);
  sample.bitrate = picked.bitrate;
  const jpeg = r.stdout.length > 2 && r.stdout[0] === 0xff && r.stdout[1] === 0xd8 ? r.stdout : null;
  return { sample, jpeg, error: null };
}

// ---------------------------------------------------------------------------------------------------------------------
// The platforms' APIs. Each is optional (a key in the Livestreams settings) and only adds to what the page or link says.

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { error?: { message?: string } | string; message?: string };
      detail = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message ?? "");
    } catch {
      // not JSON
    }
    throw new StreamReadError(`HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 200)}` : ""}`);
  }
  return (await res.json()) as T;
}

/** YouTube Data API: viewers and start time of a live video (one quota unit). The key travels in a header, not the URL. */
export async function youtubeDetails(apiKey: string, videoId: string): Promise<{ live: boolean; viewers: number | null; startedAt: Date | null; title: string | null }> {
  const body = await getJson<{ items?: Array<{ snippet?: { title?: string; liveBroadcastContent?: string }; liveStreamingDetails?: { concurrentViewers?: string; actualStartTime?: string } }> }>(
    `https://www.googleapis.com/youtube/v3/videos?part=snippet,liveStreamingDetails&id=${encodeURIComponent(videoId)}`,
    { headers: { "X-goog-api-key": apiKey } },
  );
  const item = body.items?.[0];
  const d = item?.liveStreamingDetails;
  return {
    live: item?.snippet?.liveBroadcastContent === "live",
    viewers: d?.concurrentViewers ? Number(d.concurrentViewers) : null,
    startedAt: d?.actualStartTime ? new Date(d.actualStartTime) : null,
    title: item?.snippet?.title ?? null,
  };
}

/** Client-credential tokens, kept until shortly before they expire (per node; a new node simply asks again). */
const tokens = new Map<string, { token: string; until: number }>();

async function clientToken(cacheKey: string, fetchToken: () => Promise<{ access_token: string; expires_in?: number }>): Promise<string> {
  const hit = tokens.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.token;
  const t = await fetchToken();
  tokens.set(cacheKey, { token: t.access_token, until: Date.now() + Math.max(60, (t.expires_in ?? 3600) - 120) * 1000 });
  return t.access_token;
}

export async function twitchStream(clientId: string, secret: string, pageUrl: string): Promise<{ live: boolean; viewers: number | null; startedAt: Date | null; title: string | null }> {
  const login = twitchLogin(pageUrl);
  if (!login) throw new StreamReadError("The page is not a Twitch channel link.");
  const token = await clientToken(`twitch:${clientId}`, () =>
    getJson<{ access_token: string; expires_in?: number }>("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: "client_credentials" }).toString(),
    }),
  );
  const body = await getJson<{ data?: Array<{ type?: string; viewer_count?: number; started_at?: string; title?: string }> }>(
    `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(login)}`,
    { headers: { "Client-Id": clientId, Authorization: `Bearer ${token}` } },
  );
  const s = body.data?.find((x) => x.type === "live");
  return { live: !!s, viewers: s?.viewer_count ?? null, startedAt: s?.started_at ? new Date(s.started_at) : null, title: s?.title ?? null };
}

/** Facebook Graph: the page's live videos now. Private streams have no readable link, so this is all a private one gets. */
export async function facebookLive(pageToken: string, pageId: string): Promise<{ live: boolean; viewers: number | null; title: string | null; videoUrl: string | null }> {
  if (!/^[0-9A-Za-z._-]{1,100}$/.test(pageId)) throw new StreamReadError("The Facebook page ID is not valid.");
  const body = await getJson<{ data?: Array<{ status?: string; live_views?: number; title?: string; permalink_url?: string }> }>(
    `https://graph.facebook.com/${encodeURIComponent(pageId)}/live_videos?broadcast_status=${encodeURIComponent('["LIVE"]')}&fields=id,title,status,live_views,permalink_url`,
    { headers: { Authorization: `Bearer ${pageToken}` } },
  );
  const v = body.data?.find((x) => x.status === "LIVE") ?? body.data?.[0];
  return { live: !!v, viewers: typeof v?.live_views === "number" ? v.live_views : null, title: v?.title ?? null, videoUrl: v?.permalink_url ? new URL(v.permalink_url, "https://www.facebook.com").toString() : null };
}

/** Whether a Facebook address names one video (which yt-dlp reads), rather than a page, its /live or its /videos (which it cannot). */
export function facebookVideoLink(url: string): boolean {
  try {
    const u = new URL(url);
    return /\/(videos|reels?)\/\d+/.test(u.pathname) || /^\/share\/[vr]\//.test(u.pathname) || (u.pathname.startsWith("/watch") && u.searchParams.has("v"));
  } catch {
    return false;
  }
}

const RESI = "https://api.resi.io/v1";

export interface ResiEncoder {
  id: string;
  name: string;
  /** Whatever status-like fields Resi returned, said in words (their names vary; nothing here is relied on). */
  detail: string;
}

/** Resi's encoders (read only: the dashboard never calls the Go Live routes that start or stop a stream). */
export async function resiEncoders(clientId: string, secret: string): Promise<ResiEncoder[]> {
  const token = await clientToken(`resi:${clientId}`, () =>
    getJson<{ access_token: string; expires_in?: number }>(`${RESI}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: secret, grant_type: "client_credentials" }),
    }),
  );
  const list = await getJson<Array<Record<string, unknown>>>(`${RESI}/encoders?hardwareOnly=true`, { headers: { Authorization: `Bearer ${token}` } });
  return (Array.isArray(list) ? list : []).map((e) => {
    const parts: string[] = [];
    for (const key of ["status", "state", "online", "isOnline", "streaming", "isStreaming", "connected"]) {
      const v = e[key];
      if (typeof v === "string" || typeof v === "boolean" || typeof v === "number") parts.push(`${key}: ${String(v)}`);
    }
    return { id: String(e.id ?? e.uuid ?? ""), name: String(e.name ?? e.id ?? "encoder"), detail: parts.join(", ") };
  });
}
