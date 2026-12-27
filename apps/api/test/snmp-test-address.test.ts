import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: string[] = [];
const probe = async (o: { host: string; community: string }) => (sent.push(`${o.host} ${o.community}`), { status: "ok", supplies: [], inputs: [], alerts: [] });
vi.mock("../src/printers/snmp", async (orig) => ({ ...(await orig<object>()), probePrinterSnmp: probe }));
vi.mock("../src/ups/snmp", async (orig) => ({ ...(await orig<object>()), probeUpsSnmp: probe }));
const { PrintersService } = await import("../src/printers/printers.service");
const { UpsService } = await import("../src/ups/ups.service");

/** A device saved at 10.0.0.5:161 with the community "s3cret". */
const db = { select: () => db, from: () => db, where: () => db, limit: async () => [{ host: "10.0.0.5", snmpPort: 161, snmpCommunity: "s3cret" }] };
const make = (C: unknown) => {
  const s = Object.create((C as { prototype: object }).prototype);
  s.db = db;
  s.settings = { get: async () => null };
  return s as { testConnection(o: object): Promise<{ ok: boolean; message: string }> };
};
const ID = "11111111-2222-4333-8444-555555555555";

describe.each([["printer", PrintersService, "printerId"], ["UPS", UpsService, "upsId"]] as const)("testing a %s with its saved community", (_n, C, id) => {
  beforeEach(() => void (sent.length = 0));
  it("sends it to the saved address", async () => {
    expect((await make(C).testConnection({ host: " 10.0.0.5 ", community: "[saved]", [id]: ID })).ok).toBe(true);
    expect(sent).toEqual(["10.0.0.5 s3cret"]);
  });
  it("sends nothing to another address or port", async () => {
    for (const o of [{ host: "203.0.113.9" }, { host: "10.0.0.5", port: 1161 }]) {
      const r = await make(C).testConnection({ ...o, community: "[saved]", [id]: ID });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/not the address/);
    }
    expect(sent).toEqual([]);
  });
  it("sends a typed community anywhere", async () => {
    await make(C).testConnection({ host: "203.0.113.9", community: "typed", [id]: ID });
    expect(sent).toEqual(["203.0.113.9 typed"]);
  });
});
