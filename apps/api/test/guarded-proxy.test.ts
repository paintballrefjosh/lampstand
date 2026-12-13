import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { judgeProxyTarget, startGuardedProxy } from "../src/net/guarded-proxy";
import { lanAddress } from "./lan-address";

/**
 * The proxy yt-dlp and ffmpeg connect through (livestreams). Fake servers listen on this machine's LAN address, which the
 * dashboard may contact; loopback, link-local and the stack's container names must be refused, and a redirect must reach
 * the program as the 3xx it is (its next request comes back to the proxy and is judged again).
 */

// A name that passes every rule by spelling but whose DNS answer is loopback: only the check at connect time can catch it.
vi.mock("node:dns", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns")>();
  const lookup = ((host: string, opts: unknown, cb: (...a: unknown[]) => void) => {
    if (host === "rebind.example.com") return cb(null, [{ address: "127.0.0.1", family: 4 }]);
    return (real.lookup as (...a: unknown[]) => void)(host, opts, cb);
  }) as typeof real.lookup;
  return { ...real, default: { ...real, lookup }, lookup };
});

const lan = lanAddress();
let proxy: { url: string; server: Server };
let web: Server;
let webPort = 0;
let echo: ReturnType<typeof createTcpServer>;
let echoPort = 0;

function viaProxy(target: string): Promise<{ status: number; reason: string; body: string; location?: string }> {
  const p = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: p.hostname, port: p.port, method: "GET", path: target, headers: { host: new URL(target).host } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, reason: res.statusMessage ?? "", body, location: res.headers.location }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** CONNECT through the proxy; resolves to the status line, and on 200 what the tunnel echoed back. */
function tunnel(authority: string, send = "ping"): Promise<{ statusLine: string; echoed: string }> {
  const p = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const s = connect(Number(p.port), p.hostname);
    let buf = "";
    let statusLine = "";
    s.on("connect", () => s.write(`CONNECT ${authority} HTTP/1.1\r\nhost: ${authority}\r\n\r\n`));
    s.on("data", (d) => {
      buf += d.toString("latin1");
      if (!statusLine) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        statusLine = buf.slice(0, buf.indexOf("\r\n"));
        buf = buf.slice(end + 4);
        if (!statusLine.includes(" 200 ")) return s.end();
        s.write(send);
      }
      if (buf.length >= send.length) s.end();
    });
    s.on("close", () => resolve({ statusLine, echoed: buf }));
    s.on("error", reject);
  });
}

beforeAll(async () => {
  proxy = await startGuardedProxy();
  web = createHttpServer((req, res) => {
    if (req.url === "/moved") {
      res.writeHead(302, { location: "http://127.0.0.1:9/secret" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`hello ${req.url}`);
  });
  await new Promise<void>((r) => web.listen(0, lan, r));
  webPort = (web.address() as AddressInfo).port;
  echo = createTcpServer((s) => s.pipe(s));
  await new Promise<void>((r) => echo.listen(0, lan, r));
  echoPort = (echo.address() as AddressInfo).port;
});

afterAll(() => {
  proxy?.server.close();
  web?.close();
  echo?.close();
});

describe("judgeProxyTarget", () => {
  it("allows a LAN address or a full name", () => {
    expect(judgeProxyTarget("192.168.1.20", 8080)).toEqual({ host: "192.168.1.20", port: 8080 });
    expect(judgeProxyTarget("cdn.example.com", "443")).toEqual({ host: "cdn.example.com", port: 443 });
  });
  it.each([
    ["127.0.0.1"],
    ["::1"],
    ["169.254.169.254"],
    ["::ffff:127.0.0.1"],
    ["0x7f000001"],
    ["localhost"],
    ["metadata.google.internal"],
    ["api"],
    ["garage"],
    ["meilisearch"],
    ["cockroach-1"],
    ["pp7-mac"],
  ])("refuses %s", (host) => {
    expect(() => judgeProxyTarget(host, 80)).toThrow();
  });
  it("refuses a bad port", () => {
    expect(() => judgeProxyTarget("cdn.example.com", 0)).toThrow();
    expect(() => judgeProxyTarget("cdn.example.com", "x")).toThrow();
  });
});

describe("the proxy", () => {
  it("listens on loopback only", () => {
    expect(new URL(proxy.url).hostname).toBe("127.0.0.1");
  });

  it("forwards plain http to an allowed host", async () => {
    const r = await viaProxy(`http://${lan}:${webPort}/seg1.ts?x=1`);
    expect(r.status).toBe(200);
    expect(r.body).toBe("hello /seg1.ts?x=1");
  });

  it("hands a redirect back instead of following it", async () => {
    const r = await viaProxy(`http://${lan}:${webPort}/moved`);
    expect(r.status).toBe(302);
    expect(r.location).toBe("http://127.0.0.1:9/secret");
    // ...and the program's next request, to where it was sent, is refused.
    const next = await viaProxy("http://127.0.0.1:9/secret");
    expect(next.status).toBe(403);
  });

  it.each([
    ["http://127.0.0.1:3001/api/v1/readyz"],
    ["http://169.254.169.254/latest/meta-data/"],
    ["http://api:3001/api/v1/readyz"],
    ["http://garage:3903/"],
    ["http://[::1]:80/"],
  ])("refuses http to %s", async (target) => {
    const r = await viaProxy(target);
    expect(r.status).toBe(403);
  });

  it("refuses a request that is not for an http:// address", async () => {
    const r = await viaProxy("https://cdn.example.com/x");
    expect(r.status).toBe(400);
  });

  it("tunnels CONNECT to an allowed host", async () => {
    const r = await tunnel(`${lan}:${echoPort}`, "ping");
    expect(r.statusLine).toContain(" 200 ");
    expect(r.echoed).toBe("ping");
  });

  it.each([["127.0.0.1:443"], ["169.254.169.254:443"], ["[::1]:443"], ["localhost:443"], ["garage:3900"], ["nonsense"]])(
    "refuses CONNECT to %s",
    async (authority) => {
      const r = await tunnel(authority);
      expect(r.statusLine).toMatch(/^HTTP\/1\.1 403 /);
      expect(r.echoed).toBe("");
    },
  );

  it("refuses a name whose DNS answer is not allowed, judged at connect time (CONNECT and plain http)", async () => {
    expect(() => judgeProxyTarget("rebind.example.com", 443)).not.toThrow();
    const r = await tunnel("rebind.example.com:443");
    expect(r.statusLine).toMatch(/^HTTP\/1\.1 403 /);
    expect(r.echoed).toBe("");
    const h = await viaProxy("http://rebind.example.com/latest/meta-data/");
    expect(h.status).toBe(403);
  });
});
