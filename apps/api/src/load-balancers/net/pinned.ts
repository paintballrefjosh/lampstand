import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { Agent, buildConnector } from "undici";
import { contactHostProblem, trimTrailingSlashes } from "@lampstand/shared";
import type { LbCertificateInfo } from "@lampstand/shared";
import { guardedLookup, OutboundBlockedError, assertOutboundHost } from "../../net/outbound";

/**
 * The ONE way the load balancer code talks to a HAProxy node (docs/load-balancers.md). Two rules, both enforced here:
 *
 *  1. The node's certificate must be the one pinned when the node was added. The check runs on the TLS socket right after
 *     the handshake, before undici writes a single request byte, so the Authorization header never leaves for a server
 *     that presents another certificate. A mismatch destroys the socket with a CertificateMismatchError.
 *  2. The address is judged by the outbound guard on the address really connected to (guardedLookup), and by the shared
 *     host rules for literal addresses (which the lookup never sees).
 *
 * Redirects are never followed, responses are capped at 5 MB and every request has a time limit. Nothing else in the API
 * may open a connection to a node: no fetch, no tls.connect with credentials.
 */

export class CertificateMismatchError extends Error {
  readonly expected: string;
  readonly actual: string;
  constructor(expected: string, actual: string) {
    super("The node is presenting a different TLS certificate from the one saved for it. Compare the fingerprint on the node before trusting it.");
    this.name = "CertificateMismatchError";
    this.expected = expected;
    this.actual = actual;
  }
}

/** A node request failed for a reason the caller can show: a timeout, an oversize answer, a connection error. */
export class NodeRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NodeRequestError";
  }
}

export const NODE_CONNECT_TIMEOUT_MS = 10_000;
export const NODE_REQUEST_TIMEOUT_MS = 20_000;
export const NODE_RESPONSE_LIMIT_BYTES = 5 * 1024 * 1024;

const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** What a node needs to be reached: taken from `nodeConnection()`, the password already decrypted. */
export interface NodeConnection {
  nodeId: string;
  apiUrl: string;
  username: string;
  password: string;
  tlsFingerprint: string;
}

function normaliseFingerprint(value: string): string {
  return value.trim().toUpperCase();
}

function hostOf(apiUrl: string): string {
  return new URL(apiUrl).hostname.replace(/^\[|\]$/g, "");
}

const agents = new Map<string, Agent>();

/**
 * An undici agent that connects only to a server presenting exactly `fingerprint` (SHA-256 of its leaf certificate).
 * Chain validation is off on purpose: a HAProxy node usually has a self-signed or internal certificate, and the pinned
 * fingerprint is the trust decision. One agent per fingerprint, kept for reuse.
 */
export function pinnedAgent(fingerprint: string): Agent {
  const expected = normaliseFingerprint(fingerprint);
  if (!FINGERPRINT_RE.test(expected)) throw new Error("Not a SHA-256 certificate fingerprint");
  const existing = agents.get(expected);
  if (existing) return existing;

  const base = buildConnector({
    lookup: guardedLookup,
    rejectUnauthorized: false,
    timeout: NODE_CONNECT_TIMEOUT_MS,
    // No TLS session resumption: every connection performs a full handshake that presents the certificate.
    maxCachedSessions: 0,
  });

  const agent = new Agent({
    connect: (options, callback) => {
      const problem = contactHostProblem(options.hostname, { allowShortNames: true });
      if (problem) {
        callback(new OutboundBlockedError(problem), null);
        return;
      }
      base(options, (err, socket) => {
        if (err || !socket) {
          callback(err ?? new Error("The connection to the node failed."), null);
          return;
        }
        const actual = normaliseFingerprint((socket as TLSSocket).getPeerCertificate().fingerprint256 ?? "");
        if (actual !== expected) {
          socket.destroy();
          callback(new CertificateMismatchError(expected, actual), null);
          return;
        }
        callback(null, socket);
      });
    },
  });
  agents.set(expected, agent);
  return agent;
}

/** Turns a Name/Value map from a certificate (subject or issuer) into "CN=..., O=...". */
function distinguishedName(name: unknown): string {
  if (!name || typeof name !== "object") return "";
  return Object.entries(name as Record<string, unknown>)
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(", ") : String(value ?? "")}`)
    .join(", ");
}

/**
 * The certificate a node presents, from the TLS handshake alone: no HTTP, no credentials. Used when a node is added, so
 * the person can compare the fingerprint with the one on the node.
 */
export async function probeCertificate(apiUrl: string): Promise<LbCertificateInfo> {
  const url = new URL(apiUrl);
  const host = hostOf(apiUrl);
  await assertOutboundHost(host, { allowShortNames: true });
  const port = Number(url.port || "443");
  const isAddress = /^[\d.]+$/.test(host) || host.includes(":");

  return new Promise<LbCertificateInfo>((resolve, reject) => {
    const socket = tlsConnect({
      host,
      port,
      servername: isAddress ? undefined : host,
      rejectUnauthorized: false,
      lookup: guardedLookup,
      timeout: NODE_CONNECT_TIMEOUT_MS,
    });
    let done = false;
    // Read what is needed first: a destroyed socket no longer reports its certificate.
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      fn();
      socket.destroy();
    };
    socket.once("secureConnect", () => {
      finish(() => {
        const cert = socket.getPeerCertificate();
        if (!cert || !cert.fingerprint256) {
          reject(new NodeRequestError("The node presented no certificate."));
          return;
        }
        const validTo = new Date(cert.valid_to);
        resolve({
          fingerprint: normaliseFingerprint(cert.fingerprint256),
          subject: distinguishedName(cert.subject),
          issuer: distinguishedName(cert.issuer),
          validTo: Number.isNaN(validTo.getTime()) ? "" : validTo.toISOString(),
        });
      });
    });
    socket.once("timeout", () => finish(() => reject(new NodeRequestError(`No answer from ${host}:${port} within ${NODE_CONNECT_TIMEOUT_MS / 1000} seconds.`))));
    socket.once("error", (err) => finish(() => reject(err)));
  });
}

/** One file of a multipart request (the Data Plane API's storage uploads). `content` is sent as UTF-8 text. */
export interface NodeMultipartFile {
  field: string;
  filename: string;
  content: string;
  contentType?: string;
}

export interface NodeRequestOptions {
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as the raw text of the body with the given content type (e.g. a configuration file as text/plain). */
  text?: { body: string; contentType: string };
  /** Sent as multipart/form-data. The boundary is set by fetch, so no content type is given here. */
  multipart?: { fields?: Record<string, string>; files: NodeMultipartFile[] };
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface NodeResponse {
  status: number;
  contentType: string | null;
  /** Response headers, names in lower case (the Data Plane API's `reload-id` and `configuration-version`). */
  headers: Record<string, string>;
  /** The whole answer as text, at most 5 MB. Parse it yourself. */
  text: string;
}

function causeChain(err: unknown): unknown[] {
  const out: unknown[] = [];
  let e: unknown = err;
  for (let depth = 0; e && depth < 5; depth++) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/**
 * One request to the Data Plane API of a node, with basic auth over the pinned connection. `path` is a path on the node
 * ("/v3/services/haproxy/configuration/version"), optionally with a query, never a full URL.
 */
export async function nodeRequest(
  node: NodeConnection,
  method: string,
  path: string,
  options: NodeRequestOptions = {},
): Promise<NodeResponse> {
  if (!/^\/(?!\/)[^\s#]*$/.test(path)) throw new Error("A node request takes a path, such as /v3/info");
  const url = trimTrailingSlashes(node.apiUrl) + path;
  const auth = `Basic ${Buffer.from(`${node.username}:${node.password}`, "utf8").toString("base64")}`;
  const headers: Record<string, string> = { accept: "application/json", ...(options.headers ?? {}) };
  const kinds = [options.body !== undefined, options.text !== undefined, options.multipart !== undefined].filter(Boolean).length;
  if (kinds > 1) throw new Error("A node request sends one kind of body: JSON, text or multipart");
  let body: string | FormData | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  } else if (options.text !== undefined) {
    body = options.text.body;
    headers["content-type"] = options.text.contentType;
  } else if (options.multipart !== undefined) {
    body = buildMultipart(options.multipart);
  }
  // Set last, so no caller header can replace it with another value.
  headers.authorization = auth;

  let res: Response;
  try {
    res = await fetch(url, {
      method: method.toUpperCase(),
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? NODE_REQUEST_TIMEOUT_MS),
      dispatcher: pinnedAgent(node.tlsFingerprint),
    } as RequestInit & { dispatcher: Agent });
  } catch (err) {
    for (const e of causeChain(err)) {
      if (e instanceof CertificateMismatchError || e instanceof OutboundBlockedError) throw e;
    }
    const top = err as Error;
    if (top.name === "TimeoutError" || top.name === "AbortError") {
      throw new NodeRequestError("The node did not answer in time.");
    }
    const reason = causeChain(err).map((e) => (e as Error).message).filter(Boolean).pop() ?? top.message;
    throw new NodeRequestError(`The node could not be reached: ${reason}`);
  }

  const contentType = res.headers.get("content-type");
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > NODE_RESPONSE_LIMIT_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new NodeRequestError("The node sent more than 5 MB; the answer was refused.");
      }
      chunks.push(value);
    }
  }
  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    responseHeaders[name.toLowerCase()] = value;
  });
  return { status: res.status, contentType, headers: responseHeaders, text: Buffer.concat(chunks).toString("utf8") };
}

function buildMultipart(spec: { fields?: Record<string, string>; files: NodeMultipartFile[] }): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(spec.fields ?? {})) form.append(name, value);
  for (const file of spec.files) {
    form.append(file.field, new Blob([file.content], { type: file.contentType ?? "application/octet-stream" }), file.filename);
  }
  return form;
}
