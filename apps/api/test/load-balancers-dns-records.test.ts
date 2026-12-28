import { describe, expect, it } from "vitest";
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { DnsRecord, DnsRecordCreateInput, DnsRecordDeleteInput, DnsRecordWriteResult, DnsZone } from "@lampstand/shared";
import { CloudflareError, type CloudflareApi, type CloudflareClientFactory, type CloudflareRecord, type CloudflareRecordInput, type CloudflareZone } from "../src/load-balancers/dns-providers/cloudflare";
import { LoadBalancerDnsRecords, zoneOf, type TechnitiumRecords } from "../src/load-balancers/extras/dns-records.service";
import type { ClusterAddresses, DnsRecordRow, DnsRecordStore, EndpointForDns } from "../src/load-balancers/extras/dns-records.store";
import { planRecord, recordFor } from "../src/load-balancers/extras/dns-records.plan";

/**
 * DNS records for an endpoint (docs/load-balancers.md, section 7) with in-memory stores and fake providers. The rules:
 * a public record points at the cluster's public address (A, AAAA or CNAME by its form) and an internal one at the
 * virtual IP; an existing record is reported and only replaced when asked; a removal touches only the records Lampstand
 * stored, at the provider first, and an endpoint that still has records that cannot be removed is kept.
 */

const ENDPOINT: EndpointForDns = { id: "00000000-0000-4000-8000-0000000000e1", clusterId: "c1", domain: "app.example.org", aliases: [] as string[] };
const CLUSTER: ClusterAddresses = { publicAddress: "edge.example.net", virtualIp: "10.0.0.100" };

class MemoryStore implements DnsRecordStore {
  rows: DnsRecordRow[] = [];
  private seq = 0;
  constructor(private readonly endpoints: EndpointForDns[], private readonly clusters: Map<string, ClusterAddresses>) {}
  async endpoint(id: string) {
    return this.endpoints.find((e) => e.id === id) ?? null;
  }
  async cluster(id: string) {
    return this.clusters.get(id) ?? null;
  }
  async list(endpointId: string) {
    return this.rows.filter((r) => r.endpointId === endpointId);
  }
  async get(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async insert(row: Omit<DnsRecordRow, "id" | "createdAt">) {
    const full = { ...row, id: `row-${++this.seq}`, createdAt: new Date(0) };
    this.rows.push(full);
    return full;
  }
  async delete(id: string) {
    this.rows = this.rows.filter((r) => r.id !== id);
  }
}

class FakeCloudflare implements CloudflareApi {
  records: { id: string; name: string; type: string; content: string }[] = [];
  deleteFails = new Set<string>();
  private seq = 0;
  async zoneFor(name: string): Promise<CloudflareZone> {
    if (name !== "example.org" && !name.endsWith(".example.org")) throw new CloudflareError("no zone", "not-found");
    return { id: "zone-org", name: "example.org" };
  }
  async listRecords(_zone: string, filter: { name?: string; type?: string } = {}): Promise<CloudflareRecord[]> {
    return this.records
      .filter((r) => (!filter.name || r.name === filter.name) && (!filter.type || r.type === filter.type))
      .map((r) => ({ ...r, content: r.content, ttl: 300, comment: null }));
  }
  async createRecord(_zone: string, input: CloudflareRecordInput): Promise<CloudflareRecord> {
    const r = { id: `cf-${++this.seq}`, name: input.name, type: input.type, content: input.content };
    this.records.push(r);
    return { ...r, ttl: 300, comment: null };
  }
  async deleteRecord(_zone: string, id: string): Promise<void> {
    if (this.deleteFails.has(id)) throw new CloudflareError("Cloudflare is busy", "api");
    const i = this.records.findIndex((r) => r.id === id);
    if (i < 0) throw new CloudflareError("Record does not exist.", "not-found");
    this.records.splice(i, 1);
  }
}

function zone(name: string): DnsZone {
  return { name, type: "Primary", disabled: false, dnssecStatus: null, soaSerial: 1, lastModified: null, syncFailed: false, notifyFailed: false, isExpired: false } as DnsZone;
}

class FakeTechnitium implements TechnitiumRecords {
  zoneNames = ["example.org"];
  records_: DnsRecord[] = [];
  created: { zone: string; input: DnsRecordCreateInput }[] = [];
  deleted: { zone: string; input: DnsRecordDeleteInput }[] = [];
  unreachable = false;
  gone = false;
  async zones(): Promise<DnsZone[]> {
    if (this.unreachable) throw new CloudflareError("DNS is not configured", "api");
    return this.zoneNames.map(zone);
  }
  async records(): Promise<DnsRecord[]> {
    return this.records_;
  }
  async createRecord(z: string, input: DnsRecordCreateInput): Promise<DnsRecordWriteResult> {
    this.created.push({ zone: z, input });
    return { id: "x", zone: z, before: null, after: null };
  }
  async deleteRecord(z: string, input: DnsRecordDeleteInput): Promise<DnsRecordWriteResult> {
    if (this.gone) throw new NotFoundException("Record not found; it may have been changed elsewhere.");
    this.deleted.push({ zone: z, input });
    return { id: "x", zone: z, before: null, after: null };
  }
}

function build(opts: { cf: FakeCloudflare; tech: FakeTechnitium; cluster?: ClusterAddresses }) {
  const store = new MemoryStore([ENDPOINT], new Map([["c1", opts.cluster ?? CLUSTER]]));
  const factory = { client: async () => opts.cf } as unknown as CloudflareClientFactory;
  const service = new LoadBalancerDnsRecords(store, factory, opts.tech);
  return { store, service };
}

describe("public records (Cloudflare)", () => {
  it("points a host name at the public address as a CNAME, and stores the record it made", async () => {
    const cf = new FakeCloudflare();
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    const out = await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    expect(out.results).toEqual([{ provider: "cloudflare", name: "app.example.org", status: "created", existing: null, message: null }]);
    expect(cf.records).toEqual([expect.objectContaining({ name: "app.example.org", type: "CNAME", content: "edge.example.net" })]);
    expect(store.rows).toEqual([expect.objectContaining({ provider: "cloudflare", zone: "example.org", type: "CNAME", providerRecordId: cf.records[0]!.id })]);
  });

  it("uses an A or AAAA record for an address", async () => {
    const cf = new FakeCloudflare();
    const v4 = build({ cf, tech: new FakeTechnitium(), cluster: { publicAddress: "203.0.113.9", virtualIp: "" } });
    await v4.service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    expect(cf.records[0]!.type).toBe("A");
    const cf6 = new FakeCloudflare();
    const v6 = build({ cf: cf6, tech: new FakeTechnitium(), cluster: { publicAddress: "2001:db8::9", virtualIp: "" } });
    await v6.service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    expect(cf6.records[0]!.type).toBe("AAAA");
  });

  it("reports an existing record and leaves it alone unless replacement was asked", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "old", name: "app.example.org", type: "A", content: "198.51.100.1" });
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    const out = await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    expect(out.results[0]).toMatchObject({ status: "exists", existing: "198.51.100.1" });
    expect(cf.records.map((r) => r.id)).toEqual(["old"]);
    expect(store.rows).toEqual([]);
  });

  it("replaces the conflicting record only when asked, and keeps the TXT records of the name", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "old", name: "app.example.org", type: "A", content: "198.51.100.1" });
    cf.records.push({ id: "txt", name: "app.example.org", type: "TXT", content: "verification" });
    const { store, service } = build({ cf, tech: new FakeTechnitium(), cluster: { publicAddress: "203.0.113.9", virtualIp: "" } });
    const out = await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: true });
    expect(out.results[0]!.status).toBe("replaced");
    expect(cf.records.map((r) => r.id).includes("old")).toBe(false);
    expect(cf.records.map((r) => r.id).includes("txt")).toBe(true);
    expect(store.rows).toHaveLength(1);
  });

  it("says exists, with the value, when the same record is already there", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "same", name: "app.example.org", type: "CNAME", content: "edge.example.net" });
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    const out = await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: true });
    expect(out.results[0]).toMatchObject({ status: "exists", existing: "edge.example.net" });
    expect(store.rows).toEqual([]);
  });

  it("a provider failure is a row-level error, not a thrown one", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "old", name: "app.example.org", type: "A", content: "198.51.100.1" });
    cf.deleteFails.add("old");
    const { service } = build({ cf, tech: new FakeTechnitium() });
    const out = await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: true });
    expect(out.results[0]).toMatchObject({ status: "error", message: "Cloudflare is busy" });
  });
});

describe("internal records (Technitium)", () => {
  it("points the name at the virtual IP in the longest matching zone", async () => {
    const cf = new FakeCloudflare();
    const tech = new FakeTechnitium();
    tech.zoneNames = ["example.org", "app.example.org"];
    const { store, service } = build({ cf, tech });
    const out = await service.create(ENDPOINT.id, { cloudflare: false, technitium: true, replaceExisting: false });
    expect(out.results[0]).toMatchObject({ provider: "technitium", status: "created" });
    expect(tech.created[0]).toMatchObject({ zone: "app.example.org", input: { name: "app.example.org", data: { type: "A", ipAddress: "10.0.0.100" }, createPtr: false } });
    expect(store.rows[0]).toMatchObject({ provider: "technitium", providerRecordId: "" });
  });

  it("refuses when the cluster has no virtual IP, and when Technitium is not configured", async () => {
    const noVip = build({ cf: new FakeCloudflare(), tech: new FakeTechnitium(), cluster: { publicAddress: "", virtualIp: "" } });
    const a = await noVip.service.create(ENDPOINT.id, { cloudflare: false, technitium: true, replaceExisting: false });
    expect(a.results[0]).toMatchObject({ status: "error", message: expect.stringContaining("no virtual IP") });
    const tech = new FakeTechnitium();
    tech.unreachable = true;
    const b = await build({ cf: new FakeCloudflare(), tech }).service.create(ENDPOINT.id, { cloudflare: false, technitium: true, replaceExisting: false });
    expect(b.results[0]).toMatchObject({ status: "error", message: "DNS is not configured" });
  });
});

describe("removal", () => {
  it("removes a record Lampstand created, at the provider and then its row", async () => {
    const cf = new FakeCloudflare();
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    const id = store.rows[0]!.id;
    await expect(service.remove(id)).resolves.toEqual({ id });
    expect(cf.records).toEqual([]);
    expect(store.rows).toEqual([]);
  });

  it("forgets a row whose record is already gone at the provider", async () => {
    const cf = new FakeCloudflare();
    const tech = new FakeTechnitium();
    const { store, service } = build({ cf, tech });
    await service.create(ENDPOINT.id, { cloudflare: false, technitium: true, replaceExisting: false });
    tech.gone = true;
    await service.remove(store.rows[0]!.id);
    expect(store.rows).toEqual([]);
  });

  it("forgets a Cloudflare row whose record is already gone", async () => {
    const cf = new FakeCloudflare();
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    cf.records = [];
    await service.remove(store.rows[0]!.id);
    expect(store.rows).toEqual([]);
  });

  it("does not remove a record that Lampstand did not create", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "theirs", name: "app.example.org", type: "A", content: "198.51.100.1" });
    const { store, service } = build({ cf, tech: new FakeTechnitium() });
    await expect(service.remove("row-missing")).rejects.toBeInstanceOf(NotFoundException);
    expect(store.rows).toEqual([]);
    expect(cf.records.map((r) => r.id)).toEqual(["theirs"]);
  });

  it("removeForEndpoint keeps the rows that failed and refuses, so the endpoint is not forgotten", async () => {
    const cf = new FakeCloudflare();
    const tech = new FakeTechnitium();
    tech.zoneNames = ["example.org"];
    const { store, service } = build({ cf, tech });
    await service.create(ENDPOINT.id, { cloudflare: true, technitium: false, replaceExisting: false });
    await service.create(ENDPOINT.id, { cloudflare: false, technitium: true, replaceExisting: false });
    expect(store.rows).toHaveLength(2);
    cf.deleteFails.add(cf.records[0]!.id);
    await expect(service.removeForEndpoint(ENDPOINT.id)).rejects.toBeInstanceOf(ConflictException);
    expect(store.rows.map((r) => r.provider)).toEqual(["cloudflare"]);
  });

  it("removeForEndpoint removes everything when every provider answers", async () => {
    const cf = new FakeCloudflare();
    const tech = new FakeTechnitium();
    const { store, service } = build({ cf, tech });
    await service.create(ENDPOINT.id, { cloudflare: true, technitium: true, replaceExisting: false });
    expect(await service.removeForEndpoint(ENDPOINT.id)).toBe(2);
    expect(store.rows).toEqual([]);
    expect(tech.deleted[0]).toMatchObject({ zone: "example.org", input: { removePtr: false } });
  });
});

describe("planning rules", () => {
  it("classifies a value by its form", () => {
    expect(recordFor("203.0.113.5", { allowName: true })).toEqual({ type: "A", value: "203.0.113.5" });
    expect(recordFor("2001:DB8::5", { allowName: true })).toEqual({ type: "AAAA", value: "2001:db8::5" });
    expect(recordFor("edge.example.net.", { allowName: true })).toEqual({ type: "CNAME", value: "edge.example.net" });
    expect(recordFor("edge.example.net", { allowName: false })).toBeNull();
    expect(recordFor("not a host", { allowName: true })).toBeNull();
  });

  it("plans create, exists and replace", () => {
    expect(planRecord([], { type: "A", value: "10.0.0.1" }, false)).toEqual({ kind: "create" });
    expect(planRecord([{ type: "TXT", value: "x" }], { type: "A", value: "10.0.0.1" }, false)).toEqual({ kind: "create" });
    expect(planRecord([{ type: "A", value: "10.0.0.1" }], { type: "A", value: "10.0.0.1" }, true)).toEqual({ kind: "exists", existing: "10.0.0.1" });
    expect(planRecord([{ type: "CNAME", value: "x.example.net" }], { type: "A", value: "10.0.0.1" }, false)).toEqual({ kind: "exists", existing: "x.example.net" });
    expect(planRecord([{ type: "A", value: "10.0.0.2" }], { type: "A", value: "10.0.0.1" }, true)).toEqual({
      kind: "replace",
      remove: [{ type: "A", value: "10.0.0.2" }],
    });
  });

  it("finds the longest zone that holds a name", () => {
    expect(zoneOf("a.b.example.org", ["example.org", "b.example.org", "other.org"])).toBe("b.example.org");
    expect(zoneOf("a.example.com", ["example.org"])).toBeNull();
  });
});
