import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { CloudflareClient, CloudflareClientFactory, CloudflareError } from "../src/load-balancers/dns-providers/cloudflare";
import type { SettingsService } from "../src/settings/settings.service";
import { lanAddress } from "./lan-address";

/**
 * The Cloudflare client (docs/load-balancers.md, section 6.2 and 7) against a fake Cloudflare on this machine's LAN
 * address (the outbound guard refuses loopback). The fake pages its answers two at a time, so the client's paging is
 * exercised, and it refuses the wrong token. Rules under test: the zone is the longest suffix; a record listing reads
 * every page; a token is only ever sent in the Authorization header and never shows in an error.
 */
const TOKEN = "unit-test-token-do-not-reuse";

interface FakeRecord {
  id: string;
  zone_id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  comment?: string;
}

const zones = [
  { id: "zone-org", name: "example.org" },
  { id: "zone-sub", name: "sub.example.org" },
];
const records: FakeRecord[] = [];
let seq = 0;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

function fail(res: ServerResponse, status: number, message: string): void {
  send(res, status, { success: false, errors: [{ code: 1, message }], messages: [], result: null });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
}

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return fail(res, 403, "Authentication error");
    const url = new URL(req.url ?? "/", "http://fake");
    const path = url.pathname;
    if (req.method === "GET" && path === "/client/v4/zones") {
      const name = url.searchParams.get("name");
      const found = zones.filter((z) => z.name === name);
      return send(res, 200, { success: true, errors: [], result: found, result_info: { total_pages: 1 } });
    }
    const m = path.match(/^\/client\/v4\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/);
    if (!m) return fail(res, 404, "not routed");
    const [, zoneId, recordId] = m;
    if (req.method === "GET" && !recordId) {
      const name = url.searchParams.get("name");
      const type = url.searchParams.get("type");
      const page = Number(url.searchParams.get("page") ?? "1");
      const all = records.filter((r) => r.zone_id === zoneId && (!name || r.name === name) && (!type || r.type === type));
      const slice = all.slice((page - 1) * 2, page * 2);
      return send(res, 200, { success: true, errors: [], result: slice, result_info: { total_pages: Math.max(1, Math.ceil(all.length / 2)) } });
    }
    if (req.method === "POST" && !recordId) {
      const b = await readJson(req);
      const rec: FakeRecord = {
        id: `rec-${++seq}`,
        zone_id: zoneId!,
        type: String(b.type),
        name: String(b.name),
        content: String(b.content),
        ttl: Number(b.ttl ?? 1),
        comment: typeof b.comment === "string" ? b.comment : undefined,
      };
      records.push(rec);
      return send(res, 200, { success: true, errors: [], result: rec });
    }
    if (req.method === "DELETE" && recordId) {
      const i = records.findIndex((r) => r.id === recordId && r.zone_id === zoneId);
      if (i < 0) return fail(res, 404, "Record does not exist.");
      records.splice(i, 1);
      return send(res, 200, { success: true, errors: [], result: { id: recordId } });
    }
    return fail(res, 405, "method");
  });
  await new Promise<void>((resolve) => server.listen(0, lanAddress(), () => resolve()));
  const { port } = server.address() as AddressInfo;
  base = `http://${lanAddress()}:${port}/client/v4`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Cloudflare client", () => {
  it("finds the zone by the longest suffix and ignores a wildcard prefix", async () => {
    const cf = new CloudflareClient(TOKEN, base);
    expect((await cf.zoneFor("app.sub.example.org")).id).toBe("zone-sub");
    expect((await cf.zoneFor("*.example.org")).id).toBe("zone-org");
    expect((await cf.zoneFor("www.example.org")).id).toBe("zone-org");
    await expect(cf.zoneFor("nothing.test")).rejects.toMatchObject({ kind: "not-found" });
  });

  it("lists every page of records and filters by name and type", async () => {
    const cf = new CloudflareClient(TOKEN, base);
    for (let i = 0; i < 3; i++) await cf.createRecord("zone-org", { type: "TXT", name: "_pg.example.org", content: `v${i}`, ttl: 60 });
    const all = await cf.listRecords("zone-org", { name: "_pg.example.org", type: "TXT" });
    expect(all.map((r) => r.content).sort()).toEqual(["v0", "v1", "v2"]);
    const none = await cf.listRecords("zone-org", { name: "_pg.example.org", type: "A" });
    expect(none).toEqual([]);
    for (const r of all) await cf.deleteRecord("zone-org", r.id);
  });

  it("creates and deletes a record, and a second delete is reported as not-found", async () => {
    const cf = new CloudflareClient(TOKEN, base);
    const made = await cf.createRecord("zone-org", { type: "A", name: "web.example.org", content: "192.0.2.10", ttl: 300, comment: "test" });
    expect(made).toMatchObject({ type: "A", name: "web.example.org", content: "192.0.2.10", comment: "test" });
    await cf.deleteRecord("zone-org", made.id);
    await expect(cf.deleteRecord("zone-org", made.id)).rejects.toMatchObject({ kind: "not-found" });
  });

  it("refuses a wrong token as an auth problem, without the token in the message", async () => {
    const cf = new CloudflareClient("wrong-token-value", base);
    const err = await cf.zoneFor("example.org").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudflareError);
    expect((err as CloudflareError).kind).toBe("auth");
    expect((err as Error).message).not.toContain("wrong-token-value");
    expect((err as Error).message).toMatch(/Zone Read and DNS Edit/);
  });

  it("does not talk to a loopback address (the outbound guard), and says so", async () => {
    const cf = new CloudflareClient(TOKEN, "http://127.0.0.1:9/client/v4");
    const err = await cf.zoneFor("example.org").catch((e: unknown) => e);
    expect((err as CloudflareError).kind).toBe("unreachable");
    expect((err as Error).message).toMatch(/127\.0\.0\.1/);
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it("the factory reports a missing token instead of calling out", async () => {
    const empty = { get: async () => "" } as unknown as SettingsService;
    await expect(new CloudflareClientFactory(empty).client()).rejects.toMatchObject({ kind: "not-configured" });
    const set = { get: async () => TOKEN } as unknown as SettingsService;
    await expect(new CloudflareClientFactory(set).client()).resolves.toBeInstanceOf(CloudflareClient);
  });
});
