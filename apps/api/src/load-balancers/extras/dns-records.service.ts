import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type {
  DnsRecordCreateInput,
  DnsRecordDeleteInput,
  DnsRecordData,
  DnsRecordWriteResult,
  DnsRecord,
  DnsZone,
  LbDnsInput,
  LbDnsRecord,
  LbDnsResult,
} from "@lampstand/shared";
import { CloudflareClientFactory, CloudflareError, type CloudflareApi } from "../dns-providers/cloudflare";
import { outboundBlockedMessage } from "../../net/outbound";
import { TechnitiumError } from "../../dns/technitium";
import { planRecord, recordFor, type ExistingRecord } from "./dns-records.plan";
import { DnsRecordRow, DnsRecordStore, DnsProvider, DrizzleDnsRecordStore } from "./dns-records.store";

/** The part of the Technitium DNS service the feature uses (`DnsService` satisfies it). */
export interface TechnitiumRecords {
  zones(): Promise<DnsZone[]>;
  records(zone: string): Promise<DnsRecord[]>;
  createRecord(zone: string, input: DnsRecordCreateInput): Promise<DnsRecordWriteResult>;
  deleteRecord(zone: string, input: DnsRecordDeleteInput): Promise<DnsRecordWriteResult>;
}

export const DNS_RECORD_TECHNITIUM = Symbol("DNS_RECORD_TECHNITIUM");

/** The Technitium data of an A, AAAA or CNAME record, for an add or a delete. */
export function technitiumData(type: string, value: string): DnsRecordData {
  if (type === "A") return { type: "A", ipAddress: value };
  if (type === "AAAA") return { type: "AAAA", ipAddress: value };
  if (type === "CNAME") return { type: "CNAME", cname: value };
  throw new BadRequestException(`Lampstand does not manage ${type} records.`);
}

/** The longest zone of Technitium that holds the name, or null. */
export function zoneOf(name: string, zones: string[]): string | null {
  const n = name.toLowerCase().replace(/\.$/, "").replace(/^\*\./, "");
  let best: string | null = null;
  for (const z of zones) {
    const zl = z.toLowerCase().replace(/\.$/, "");
    if ((n === zl || n.endsWith(`.${zl}`)) && (best === null || zl.length > best.length)) best = zl;
  }
  return best;
}

/** A message that can be shown: the provider's own sentence, or the outbound guard's. Never a request. */
function readable(err: unknown): string {
  const blocked = outboundBlockedMessage(err);
  if (blocked) return blocked;
  if (err instanceof CloudflareError || err instanceof TechnitiumError || err instanceof NotFoundException) return err.message;
  if (err instanceof BadRequestException) return String(err.message);
  return err instanceof Error ? err.message.slice(0, 300) : "The DNS provider did not answer.";
}

function toLbRecord(row: DnsRecordRow): LbDnsRecord {
  return {
    id: row.id,
    endpointId: row.endpointId,
    provider: row.provider,
    zone: row.zone,
    name: row.name,
    type: row.type,
    value: row.value,
    createdAt: row.createdAt.toISOString(),
  };
}

type DnsOutcome = Omit<LbDnsResult["results"][number], "name">;

const RECORD_COMMENT = "Created by Lampstand (load balancer)";

/**
 * DNS records for an endpoint (docs/load-balancers.md, section 7). A public record goes to Cloudflare and points at the
 * cluster's public address; an internal record goes to Technitium and points at the virtual IP. Only records Lampstand
 * created are stored, and only those are removed: an existing record is reported and left alone unless the caller
 * asked for a replacement.
 */
@Injectable()
export class LoadBalancerDnsRecords {
  constructor(
    @Inject(DrizzleDnsRecordStore) private readonly store: DnsRecordStore,
    private readonly cloudflare: CloudflareClientFactory,
    @Inject(DNS_RECORD_TECHNITIUM) private readonly technitium: TechnitiumRecords,
  ) {}

  async list(endpointId: string): Promise<LbDnsRecord[]> {
    await this.endpointOrThrow(endpointId);
    return (await this.store.list(endpointId)).map(toLbRecord);
  }

  async create(endpointId: string, input: LbDnsInput): Promise<LbDnsResult> {
    const endpoint = await this.endpointOrThrow(endpointId);
    const cluster = await this.store.cluster(endpoint.clusterId);
    if (!cluster) throw new NotFoundException("No such load balancer cluster");
    const results: LbDnsResult["results"] = [];
    for (const name of [endpoint.domain, ...endpoint.aliases]) {
      if (input.cloudflare) {
        results.push({ name, ...(await this.createCloudflare(endpoint.id, name, cluster.publicAddress, input.replaceExisting)) });
      }
      if (input.technitium) {
        results.push({ name, ...(await this.createTechnitium(endpoint.id, name, cluster.virtualIp, input.replaceExisting)) });
      }
    }
    return { results };
  }

  /** Removes one record Lampstand created, at the provider first, then its row. */
  async remove(recordId: string): Promise<{ id: string }> {
    const row = await this.store.get(recordId);
    if (!row) throw new NotFoundException("No such DNS record");
    await this.removeAtProvider(row);
    await this.store.delete(recordId);
    return { id: recordId };
  }

  /**
   * For deleting an endpoint: removes every record Lampstand created for it. Throws, keeping the rows that failed, when
   * one cannot be removed, so the endpoint is not deleted and its records are not forgotten.
   */
  async removeForEndpoint(endpointId: string): Promise<number> {
    const rows = await this.store.list(endpointId);
    const failures: string[] = [];
    let removed = 0;
    for (const row of rows) {
      try {
        await this.removeAtProvider(row);
        await this.store.delete(row.id);
        removed++;
      } catch (err) {
        failures.push(`${row.name} (${row.provider}): ${readable(err)}`);
      }
    }
    if (failures.length > 0) {
      throw new ConflictException(`Some DNS records could not be removed, so the endpoint was kept: ${failures.join("; ")}`);
    }
    return removed;
  }

  private async endpointOrThrow(endpointId: string) {
    const endpoint = await this.store.endpoint(endpointId);
    if (!endpoint) throw new NotFoundException("No such endpoint");
    return endpoint;
  }

  private async createCloudflare(endpointId: string, domain: string, publicAddress: string, replaceExisting: boolean): Promise<DnsOutcome> {
    const want = recordFor(publicAddress, { allowName: true });
    if (!want) return failed("cloudflare", "The cluster has no public address that is an IP address or a host name.");
    try {
      const api: CloudflareApi = await this.cloudflare.client();
      const zone = await api.zoneFor(domain);
      const existing = await api.listRecords(zone.id, { name: domain.toLowerCase() });
      const plan = planRecord(existing.map(asExisting), want, replaceExisting);
      if (plan.kind === "exists") {
        return { provider: "cloudflare", status: "exists", existing: plan.existing, message: "A record of that name exists. Replace it to point it here." };
      }
      if (plan.kind === "replace") {
        for (const old of existing.filter((e) => plan.remove.some((r) => r.type === e.type && r.value === e.content))) {
          await api.deleteRecord(zone.id, old.id);
        }
      }
      const created = await api.createRecord(zone.id, { type: want.type, name: domain.toLowerCase(), content: want.value, ttl: 300, comment: RECORD_COMMENT });
      await this.store.insert({
        endpointId,
        provider: "cloudflare",
        zone: zone.name,
        name: domain.toLowerCase(),
        type: want.type,
        value: want.value,
        providerRecordId: created.id,
      });
      return { provider: "cloudflare", status: plan.kind === "replace" ? "replaced" : "created", existing: null, message: null };
    } catch (err) {
      return failed("cloudflare", readable(err));
    }
  }

  private async createTechnitium(endpointId: string, domain: string, virtualIp: string, replaceExisting: boolean): Promise<DnsOutcome> {
    const want = recordFor(virtualIp, { allowName: false });
    if (!want) return failed("technitium", "The cluster has no virtual IP address to point an internal record at.");
    try {
      const zones = (await this.technitium.zones()).map((z) => z.name);
      const zone = zoneOf(domain, zones);
      if (!zone) return failed("technitium", `Technitium has no zone for ${domain}.`);
      const name = domain.toLowerCase();
      const all = await this.technitium.records(zone);
      const here = all.filter((r) => r.name.toLowerCase().replace(/\.$/, "") === name);
      const existing: ExistingRecord[] = here.map((r) => ({ type: r.type, value: r.value }));
      const plan = planRecord(existing, want, replaceExisting);
      if (plan.kind === "exists") {
        return { provider: "technitium", status: "exists", existing: plan.existing, message: "A record of that name exists. Replace it to point it here." };
      }
      if (plan.kind === "replace") {
        for (const old of here.filter((r) => plan.remove.some((x) => x.type === r.type && x.value === r.value))) {
          if (!old.data) throw new ConflictException(`The record ${name} (${old.type}) has a form Lampstand cannot remove; remove it in the DNS page.`);
          await this.technitium.deleteRecord(zone, { name, data: old.data, removePtr: false });
        }
      }
      await this.technitium.createRecord(zone, {
        name,
        comments: RECORD_COMMENT,
        data: technitiumData(want.type, want.value),
        createPtr: false,
        replacePtr: [],
        createPtrZone: false,
      });
      await this.store.insert({
        endpointId,
        provider: "technitium",
        zone,
        name,
        type: want.type,
        value: want.value,
        providerRecordId: "",
      });
      return { provider: "technitium", status: plan.kind === "replace" ? "replaced" : "created", existing: null, message: null };
    } catch (err) {
      return failed("technitium", readable(err));
    }
  }

  /** A record that is already gone counts as removed. */
  private async removeAtProvider(row: DnsRecordRow): Promise<void> {
    if (row.provider === "cloudflare") {
      const api = await this.cloudflare.client();
      try {
        const zone = await api.zoneFor(row.zone);
        let id = row.providerRecordId;
        if (id === "") {
          const match = (await api.listRecords(zone.id, { name: row.name, type: row.type })).find((r) => r.content === row.value);
          if (!match) return;
          id = match.id;
        }
        await api.deleteRecord(zone.id, id);
      } catch (err) {
        if (err instanceof CloudflareError && err.kind === "not-found") return;
        throw err;
      }
      return;
    }
    try {
      await this.technitium.deleteRecord(row.zone, { name: row.name, data: technitiumData(row.type, row.value), removePtr: false });
    } catch (err) {
      // Technitium says not found when the record was changed elsewhere; there is nothing left to remove.
      if (err instanceof NotFoundException) return;
      throw err;
    }
  }
}

function asExisting(r: { type: string; content: string }): ExistingRecord {
  return { type: r.type, value: r.content };
}

function failed(provider: DnsProvider, message: string): DnsOutcome {
  return { provider, status: "error", existing: null, message };
}
