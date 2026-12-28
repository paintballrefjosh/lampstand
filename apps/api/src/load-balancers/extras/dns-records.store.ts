import { Inject, Injectable } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { DB, type Db } from "../../db/db.module";
import { lbClusters, lbDnsRecords, lbEndpoints } from "../../db/schema";

export type DnsProvider = "cloudflare" | "technitium";

export interface DnsRecordRow {
  id: string;
  endpointId: string;
  provider: DnsProvider;
  zone: string;
  name: string;
  type: string;
  value: string;
  providerRecordId: string;
  createdAt: Date;
}

export interface EndpointForDns {
  id: string;
  clusterId: string;
  domain: string;
  aliases: string[];
}

export interface ClusterAddresses {
  publicAddress: string;
  virtualIp: string;
}

/** The rows the DNS feature reads and writes. Only `lb_dns_records` is written, plus reads of the endpoint and cluster. */
export interface DnsRecordStore {
  endpoint(endpointId: string): Promise<EndpointForDns | null>;
  cluster(clusterId: string): Promise<ClusterAddresses | null>;
  list(endpointId: string): Promise<DnsRecordRow[]>;
  get(recordId: string): Promise<DnsRecordRow | null>;
  insert(row: Omit<DnsRecordRow, "id" | "createdAt">): Promise<DnsRecordRow>;
  delete(recordId: string): Promise<void>;
}

/** Drizzle implementation of the store. */
@Injectable()
export class DrizzleDnsRecordStore implements DnsRecordStore {
  constructor(@Inject(DB) private readonly db: Db) {}

  async endpoint(endpointId: string): Promise<EndpointForDns | null> {
    const [row] = await this.db
      .select({ id: lbEndpoints.id, clusterId: lbEndpoints.clusterId, domain: lbEndpoints.domain, aliases: lbEndpoints.aliases })
      .from(lbEndpoints)
      .where(eq(lbEndpoints.id, endpointId))
      .limit(1);
    return row ?? null;
  }

  async cluster(clusterId: string): Promise<ClusterAddresses | null> {
    const [row] = await this.db
      .select({ publicAddress: lbClusters.publicAddress, virtualIp: lbClusters.virtualIp })
      .from(lbClusters)
      .where(eq(lbClusters.id, clusterId))
      .limit(1);
    return row ?? null;
  }

  async list(endpointId: string): Promise<DnsRecordRow[]> {
    return this.db.select().from(lbDnsRecords).where(eq(lbDnsRecords.endpointId, endpointId)).orderBy(asc(lbDnsRecords.createdAt));
  }

  async get(recordId: string): Promise<DnsRecordRow | null> {
    const [row] = await this.db.select().from(lbDnsRecords).where(eq(lbDnsRecords.id, recordId)).limit(1);
    return row ?? null;
  }

  async insert(row: Omit<DnsRecordRow, "id" | "createdAt">): Promise<DnsRecordRow> {
    const [inserted] = await this.db.insert(lbDnsRecords).values(row).returning();
    return inserted!;
  }

  async delete(recordId: string): Promise<void> {
    await this.db.delete(lbDnsRecords).where(eq(lbDnsRecords.id, recordId));
  }
}
