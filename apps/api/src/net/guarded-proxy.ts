import { createServer, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { blockedAddress, contactHostProblem, normaliseContactHost } from "@lampstand/shared";
import { guardedLookup } from "./outbound";

/**
 * A forward proxy on 127.0.0.1 for programs the API runs that connect out on their own (yt-dlp and ffmpeg for
 * livestreams). Every connection they make goes through here and is judged like `outboundFetch`'s: the host by the shared
 * `contactHostProblem` (never this machine, link-local, the stack's containers or a one-word name), then the address the
 * socket really connects to by `guardedLookup` (so a name that changes its answer gains nothing). That covers the three
 * ways round the old check of the first host only: a redirect, an address listed inside an HLS/DASH playlist, and DNS
 * rebinding. The proxy never follows a redirect itself: the program gets the 3xx and its next request comes back here.
 *
 * HTTPS goes through CONNECT (the proxy sees the host and port, not the content); plain HTTP is forwarded. Only loopback
 * can reach it (it listens on 127.0.0.1 inside the api container). A refusal is a 403 with the reason in the status line.
 */

const IDLE_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
const MAX_CONNECTIONS = 64;
const HOP_BY_HOP = new Set(["proxy-connection", "proxy-authorization", "connection", "keep-alive", "te", "trailer", "upgrade"]);

export class ProxyRefusal extends Error {}

/** The host and port a request may go to, or a refusal. Exported for the unit test. */
export function judgeProxyTarget(rawHost: string, rawPort: string | number): { host: string; port: number } {
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ProxyRefusal("bad port");
  const host = normaliseContactHost(rawHost);
  if (!host) throw new ProxyRefusal("no host");
  const problem = contactHostProblem(host);
  if (problem) throw new ProxyRefusal(problem);
  // Node skips the lookup for an address literal, so judge it here (contactHostProblem already did; this is the floor).
  if (isIP(host) && blockedAddress(host)) throw new ProxyRefusal(`${host} may not be contacted`);
  return { host, port };
}

/** `host:port` or `[v6]:port` from a CONNECT line. */
function splitAuthority(authority: string): { host: string; port: string } {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(authority) ?? /^([^:]+):(\d+)$/.exec(authority);
  if (!m) throw new ProxyRefusal("bad CONNECT target");
  return { host: m[1]!, port: m[2]! };
}

function refuse(res: ServerResponse, status: number, why: string): void {
  if (res.headersSent) return void res.destroy();
  // The reason goes in the status text: ffmpeg and yt-dlp print it, so the stream's error says what was refused.
  res.writeHead(status, why.replace(/[^\x20-\x7e]/g, " ").slice(0, 120), { "content-type": "text/plain", connection: "close" });
  res.end(`${why}\n`);
}

function refuseSocket(socket: Duplex, status: number, why: string): void {
  socket.end(`HTTP/1.1 ${status} ${why.replace(/[^\x20-\x7e]/g, " ").slice(0, 120)}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
}

function onRequest(req: IncomingMessage, res: ServerResponse): void {
  let target: URL;
  try {
    target = new URL(req.url ?? "");
  } catch {
    return refuse(res, 400, "a proxy request needs an absolute http:// address");
  }
  if (target.protocol !== "http:") return refuse(res, 400, "only http:// is forwarded; https goes through CONNECT");
  let to: { host: string; port: number };
  try {
    to = judgeProxyTarget(target.hostname.replace(/^\[|\]$/g, ""), target.port || 80);
  } catch (err) {
    return refuse(res, 403, (err as Error).message);
  }
  const headers: OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k.toLowerCase()) && v !== undefined) headers[k] = v;
  headers.connection = "close";
  const out = httpRequest({ host: to.host, port: to.port, method: req.method, path: `${target.pathname}${target.search}`, headers, lookup: guardedLookup, agent: false, timeout: CONNECT_TIMEOUT_MS });
  out.on("response", (up) => {
    const back: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k.toLowerCase()) && v !== undefined) back[k] = v;
    res.writeHead(up.statusCode ?? 502, up.statusMessage, back);
    up.pipe(res);
  });
  out.on("timeout", () => out.destroy(new Error("no answer")));
  out.on("error", (err) => refuse(res, err.name === "OutboundBlockedError" ? 403 : 502, err.message));
  req.pipe(out);
}

function onConnect(req: IncomingMessage, client: Duplex, head: Buffer): void {
  let to: { host: string; port: number };
  try {
    const { host, port } = splitAuthority(req.url ?? "");
    to = judgeProxyTarget(host, port);
  } catch (err) {
    return refuseSocket(client, 403, (err as Error).message);
  }
  const upstream: Socket = connect({ host: to.host, port: to.port, lookup: guardedLookup, timeout: CONNECT_TIMEOUT_MS });
  let open = false;
  const fail = (err: Error) => {
    // Before the tunnel is up the client can still be told why; after, the bytes are the program's, so just close.
    if (!open) refuseSocket(client, err.name === "OutboundBlockedError" ? 403 : 502, err.message);
    else client.destroy();
    upstream.destroy();
  };
  upstream.once("timeout", () => fail(new Error("no answer")));
  upstream.on("error", fail);
  upstream.once("connect", () => {
    open = true;
    upstream.setTimeout(IDLE_MS);
    upstream.removeAllListeners("timeout");
    upstream.on("timeout", () => {
      upstream.destroy();
      client.destroy();
    });
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  client.on("error", () => upstream.destroy());
  client.on("close", () => upstream.destroy());
}

/** Start a proxy on 127.0.0.1 with a free port; resolves to its address (`http://127.0.0.1:<port>`) and the server. */
export function startGuardedProxy(): Promise<{ url: string; server: Server }> {
  const server = createServer(onRequest);
  server.on("connect", onConnect);
  server.on("clientError", (_err, socket) => socket.destroy());
  server.maxConnections = MAX_CONNECTIONS;
  server.keepAliveTimeout = 5_000;
  server.requestTimeout = 0; // a stream is read for as long as the sample lasts; the idle limit is per socket
  server.headersTimeout = 15_000;
  server.setTimeout(IDLE_MS);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return reject(new Error("the proxy has no port"));
      server.unref();
      resolve({ url: `http://127.0.0.1:${addr.port}`, server });
    });
  });
}

let started: Promise<string> | null = null;

/** This process's proxy for livestream programs, started on first use. A failure to start is retried on the next call. */
export function livestreamProxyUrl(): Promise<string> {
  if (!started) {
    started = startGuardedProxy().then(
      (p) => p.url,
      (err: unknown) => {
        started = null;
        throw err;
      },
    );
  }
  return started;
}
