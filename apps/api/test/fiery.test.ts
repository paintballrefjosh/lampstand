import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { probeFieryQueue } from "../src/printers/fiery";
import { PrintersService } from "../src/printers/printers.service";
import { lanAddress } from "./lan-address";

const lan = lanAddress();

describe("the Fiery check goes through the outbound guard", () => {
  it("never contacts this machine or the stack's own containers", async () => {
    for (const apiUrl of ["http://127.0.0.1:9", "http://169.254.169.254", "http://api:3001", "http://cockroach-1:8080", "file:///etc/passwd"]) {
      const r = await probeFieryQueue({ apiUrl, apiKey: "k", timeoutMs: 500 });
      expect(r.queueDepth, apiUrl).toBeNull();
      expect(r.error, apiUrl).toMatch(/not allowed|may not? contact|may contact|Only http/);
    }
  });

  it("refuses to save such an address, and leaves an unchanged old one alone", async () => {
    const saved = { id: "p", name: "P", host: "10.0.0.9", kind: "fiery", fieryApiUrl: "http://127.0.0.1", createdAt: new Date(), updatedAt: new Date() };
    const returning = async () => [saved];
    const db = {
      insert: () => ({ values: () => ({ returning }) }),
      select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([saved]), { limit: async () => [saved] }) }) }),
      update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
    };
    const svc = new PrintersService(db as never, {} as never, { register: vi.fn() } as never);
    const input = { name: "P", host: "10.0.0.9", kind: "fiery", snmpPort: 161, fieryApiKey: null } as const;
    await expect(svc.create({ ...input, fieryApiUrl: "http://127.0.0.1" } as never)).rejects.toThrow(/Fiery API URL/);
    await expect(svc.create({ ...input, fieryApiUrl: "https://fiery.example.org" } as never)).resolves.toBeTruthy();
    await expect(svc.create({ ...input, fieryApiUrl: null } as never)).resolves.toBeTruthy();
    await expect(svc.update("p", { fieryApiUrl: "http://garage:3900" })).rejects.toThrow(/Fiery API URL/);
    await expect(svc.update("p", { fieryApiUrl: "http://127.0.0.1", name: "New" })).resolves.toBeTruthy();
  });
});

describe.skipIf(!lan)("the Fiery API key", () => {
  let printer: Server;
  let elsewhere: Server;
  let redirect = false;
  const got: { at: string; key: unknown }[] = [];
  const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, lan!, () => ok((s.address() as AddressInfo).port)));
  let port = 0;

  beforeAll(async () => {
    elsewhere = createServer((q, r) => (got.push({ at: "elsewhere", key: q.headers["api-key"] }), r.end('{"items":[1]}')));
    const other = await listen(elsewhere);
    printer = createServer((q, r) => {
      got.push({ at: "printer", key: q.headers["api-key"] });
      if (redirect) r.writeHead(302, { location: `http://${lan}:${other}/` }).end();
      else r.end('{"items":[1,2,3]}');
    });
    port = await listen(printer);
  });
  afterAll(() => (printer?.close(), elsewhere?.close()));

  it("reaches the printer, and is not carried to where the printer redirects", async () => {
    const probe = () => probeFieryQueue({ apiUrl: `http://${lan}:${port}/`, apiKey: "secret-key", timeoutMs: 3000 });
    expect(await probe()).toEqual({ queueDepth: 3 });
    expect(got).toEqual([{ at: "printer", key: "secret-key" }]);
    redirect = true;
    got.length = 0;
    await probe();
    expect(got).toEqual([{ at: "printer", key: "secret-key" }, { at: "elsewhere", key: undefined }]);
  });
});
