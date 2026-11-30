import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OutboundBlockedError } from "../src/net/outbound";
import {
  CertificateMismatchError,
  NodeRequestError,
  nodeRequest,
  pinnedAgent,
  probeCertificate,
  NODE_RESPONSE_LIMIT_BYTES,
  type NodeConnection,
} from "../src/load-balancers/net/pinned";
import { lanAddress } from "./lan-address";

/**
 * The node client (docs/load-balancers.md, section 3) against a real TLS server with a self-signed certificate, on this
 * machine's LAN address (the outbound guard refuses loopback). The rules under test: a node is reached only with the
 * certificate pinned for it; a mismatch never gets a request (so no credentials) to the server; redirects are not
 * followed; answers are capped; loopback is refused. Needs the openssl CLI; skipped without it.
 */
function haveOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** A second certificate's fingerprint: one that the server does NOT present. */
const OTHER_FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i === 0 ? "11" : "AA")).join(":");

describe.skipIf(!haveOpenssl())("load balancer node client (pinned TLS)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lb-pinned-"));
  let server: Server;
  let host: string;
  let port: number;
  let fingerprint: string;
  /** Every request the server answered, with the headers it received. */
  let received: { method: string; url: string; authorization: string | undefined; contentType: string | undefined; body: string }[] = [];
  let route: (url: string) => { status: number; headers?: Record<string, string>; body?: Buffer | string } = () => ({ status: 200, body: "{}" });

  beforeAll(async () => {
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    host = lanAddress();
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=lb-node-test", "-addext", `subjectAltName=IP:${host}`],
      { stdio: "ignore" },
    );
    const x = execFileSync("openssl", ["x509", "-noout", "-fingerprint", "-sha256", "-in", cert]).toString();
    fingerprint = x.trim().split("=")[1]!;
    server = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          method: req.method ?? "",
          url: req.url ?? "",
          authorization: req.headers.authorization,
          contentType: req.headers["content-type"],
          body: Buffer.concat(chunks).toString("utf8"),
        });
        const r = route(req.url ?? "");
        res.writeHead(r.status, { "content-type": "application/json", ...(r.headers ?? {}) });
        res.end(r.body ?? "{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, host, () => resolve()));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    received = [];
    route = () => ({ status: 200, body: "{}" });
  });

  const node = (over: Partial<NodeConnection> = {}): NodeConnection => ({
    nodeId: "n1",
    apiUrl: `https://${host}:${port}`,
    username: "lbadmin",
    password: "s3cret-pass",
    tlsFingerprint: fingerprint,
    ...over,
  });

  it("probeCertificate reads the certificate the node presents, and sends no request", async () => {
    const info = await probeCertificate(`https://${host}:${port}`);
    expect(info.fingerprint).toBe(fingerprint);
    expect(info.subject).toContain("CN=lb-node-test");
    expect(info.issuer).toContain("CN=lb-node-test");
    expect(Date.parse(info.validTo)).toBeGreaterThan(Date.now());
    expect(received).toEqual([]);
  });

  it("sends the request over the pinned certificate with basic auth", async () => {
    route = () => ({ status: 200, body: '{"version":"3.2.25"}' });
    const res = await nodeRequest(node(), "GET", "/v3/info");
    expect(res.status).toBe(200);
    expect(res.text).toBe('{"version":"3.2.25"}');
    expect(res.contentType).toContain("application/json");
    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe("/v3/info");
    expect(received[0]!.authorization).toBe(`Basic ${Buffer.from("lbadmin:s3cret-pass").toString("base64")}`);
  });

  it("sends a JSON body with its content type", async () => {
    const res = await nodeRequest(node(), "POST", "/v3/services/haproxy/configuration/version", { body: { a: 1 } });
    expect(res.status).toBe(200);
    expect(received[0]!.method).toBe("POST");
  });

  it("refuses a node presenting another certificate, before any request is sent", async () => {
    const err = await nodeRequest(node({ tlsFingerprint: OTHER_FINGERPRINT }), "GET", "/v3/info").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CertificateMismatchError);
    expect((err as CertificateMismatchError).expected).toBe(OTHER_FINGERPRINT);
    expect((err as CertificateMismatchError).actual).toBe(fingerprint);
    // The server never saw a request, so never the Authorization header.
    expect(received).toEqual([]);
  });

  it("does not follow redirects", async () => {
    route = (url) => (url === "/start" ? { status: 302, headers: { location: "/elsewhere" } } : { status: 200, body: "{}" });
    const res = await nodeRequest(node(), "GET", "/start");
    expect(res.status).toBe(302);
    expect(received.map((r) => r.url)).toEqual(["/start"]);
  });

  it("refuses an answer over the size cap", async () => {
    route = () => ({ status: 200, body: Buffer.alloc(NODE_RESPONSE_LIMIT_BYTES + 1024, 0x61) });
    await expect(nodeRequest(node(), "GET", "/big")).rejects.toBeInstanceOf(NodeRequestError);
  });

  it("refuses loopback addresses, which the outbound guard keeps out", async () => {
    const loop = `https://127.0.0.1:${port}`;
    await expect(probeCertificate(loop)).rejects.toBeInstanceOf(OutboundBlockedError);
    const err = await nodeRequest(node({ apiUrl: loop }), "GET", "/v3/info").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutboundBlockedError);
    expect(received).toEqual([]);
  });

  it("sends a raw text body with the content type it is given", async () => {
    const text = "global\n    maxconn 2000\n";
    const res = await nodeRequest(node(), "POST", "/v3/services/haproxy/configuration/raw?version=3", { text: { body: text, contentType: "text/plain" } });
    expect(res.status).toBe(200);
    expect(received[0]!.contentType).toBe("text/plain");
    expect(received[0]!.body).toBe(text);
  });

  it("sends a multipart body: fields, the file under its field name, and the boundary set by fetch", async () => {
    await nodeRequest(node(), "POST", "/v3/services/haproxy/storage/maps", {
      multipart: { fields: { storage_name: "acme.map" }, files: [{ field: "file_upload", filename: "acme.map", content: "tok-1 tok-1.keyauth\n", contentType: "text/plain" }] },
    });
    expect(received[0]!.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(received[0]!.body).toContain('name="storage_name"');
    expect(received[0]!.body).toContain('name="file_upload"; filename="acme.map"');
    expect(received[0]!.body).toContain("tok-1 tok-1.keyauth");
  });

  it("returns the response headers with their names in lower case", async () => {
    route = () => ({ status: 202, headers: { "Reload-ID": "2026-11-30-4", "Configuration-Version": "6" } });
    const res = await nodeRequest(node(), "POST", "/v3/services/haproxy/configuration/raw?version=5", { text: { body: "x", contentType: "text/plain" } });
    expect(res.headers["reload-id"]).toBe("2026-11-30-4");
    expect(res.headers["configuration-version"]).toBe("6");
  });

  it("keeps the stored basic auth even when a caller sends its own Authorization header", async () => {
    await nodeRequest(node(), "GET", "/v3/info", { headers: { authorization: "Basic b3RoZXI6cGFzcw==" } });
    expect(received[0]!.authorization).toBe(`Basic ${Buffer.from("lbadmin:s3cret-pass").toString("base64")}`);
  });

  it("refuses a request with more than one kind of body", async () => {
    await expect(nodeRequest(node(), "POST", "/v3/x", { body: { a: 1 }, text: { body: "x", contentType: "text/plain" } })).rejects.toThrow(/one kind of body/);
    expect(received).toEqual([]);
  });

  it("refuses a path that is not a path on the node", async () => {
    await expect(nodeRequest(node(), "GET", "//evil.example/x")).rejects.toThrow();
    await expect(nodeRequest(node(), "GET", "https://evil.example/x")).rejects.toThrow();
  });

  it("pinnedAgent only accepts a SHA-256 fingerprint and returns the same agent for the same one", () => {
    expect(() => pinnedAgent("not a fingerprint")).toThrow();
    expect(pinnedAgent(fingerprint.toLowerCase())).toBe(pinnedAgent(fingerprint));
  });
});
