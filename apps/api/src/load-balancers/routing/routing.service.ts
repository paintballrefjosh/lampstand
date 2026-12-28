import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq } from "drizzle-orm";
import type { LbBackend, LbBackendInput, LbEndpoint, LbEndpointInput } from "@lampstand/shared";
import { dbErrorCode } from "@lampstand/shared/db";
import { DB, type Db } from "../../db/db.module";
import { lbBackends, lbCertificates, lbClusters, lbEndpoints, lbNodes } from "../../db/schema";
import { LoadBalancerDnsRecords } from "../extras/dns-records.service";
import { LB_HTTP_FRONTEND, LB_HTTPS_FRONTEND } from "../shared/node-layout";
import { certificateCovers, desiredRoutes, endpointNotes } from "./routing-desired";

type BackendRow = typeof lbBackends.$inferSelect;
type EndpointRow = typeof lbEndpoints.$inferSelect;

export function toBackend(row: BackendRow): LbBackend {
  return {
    id: row.id,
    clusterId: row.clusterId,
    name: row.name,
    balance: row.balance as LbBackend["balance"],
    healthCheck: row.healthCheck,
    tls: row.tls,
    servers: row.servers,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toEndpoint(row: EndpointRow, backendName: string): LbEndpoint {
  return {
    id: row.id,
    clusterId: row.clusterId,
    domain: row.domain,
    aliases: row.aliases,
    pathPrefix: row.pathPrefix,
    backendId: row.backendId,
    https: row.https,
    redirectHttp: row.redirectHttp,
    certificateId: row.certificateId,
    backendName,
    state: row.state,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The frontends Lampstand adds to a node. HAProxy does not let a backend share a frontend's name. */
const RESERVED_NAMES: readonly string[] = [LB_HTTP_FRONTEND, LB_HTTPS_FRONTEND];
const BACKEND_TAKEN = "A backend with that name already exists in this cluster.";
const ENDPOINT_TAKEN = "An endpoint for that host name and path already exists in this cluster.";

/**
 * Backends and endpoints as the database holds them (docs/load-balancers.md, section 4): the rows are the desired state the
 * planner reads. These routes change only the rows; nothing reaches a node until an apply (routing-plan.service.ts).
 */
@Injectable()
export class LoadBalancerRouting {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly dns: LoadBalancerDnsRecords,
  ) {}

  async listBackends(clusterId: string): Promise<LbBackend[]> {
    await this.clusterOrThrow(clusterId);
    const rows = await this.db.select().from(lbBackends).where(eq(lbBackends.clusterId, clusterId)).orderBy(asc(lbBackends.name));
    return rows.map(toBackend);
  }

  async createBackend(clusterId: string, input: LbBackendInput): Promise<LbBackend> {
    await this.clusterOrThrow(clusterId);
    assertNotReserved(input.name);
    try {
      const [row] = await this.db
        .insert(lbBackends)
        .values({ clusterId, name: input.name, balance: input.balance, healthCheck: input.healthCheck, tls: input.tls, servers: input.servers })
        .returning();
      return toBackend(row!);
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(BACKEND_TAKEN);
      throw err;
    }
  }

  async updateBackend(backendId: string, input: LbBackendInput): Promise<LbBackend> {
    const current = await this.backendOrThrow(backendId);
    assertNotReserved(input.name);
    try {
      await this.db
        .update(lbBackends)
        .set({ name: input.name, balance: input.balance, healthCheck: input.healthCheck, tls: input.tls, servers: input.servers, updatedAt: new Date() })
        .where(eq(lbBackends.id, backendId));
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(BACKEND_TAKEN);
      throw err;
    }
    return toBackend({ ...current, ...input, updatedAt: new Date() } as BackendRow);
  }

  /** Refused while an endpoint routes to the backend: the endpoint would lose its target. */
  async deleteBackend(backendId: string): Promise<{ id: string }> {
    const backend = await this.backendOrThrow(backendId);
    const users = await this.db.select({ domain: lbEndpoints.domain, pathPrefix: lbEndpoints.pathPrefix }).from(lbEndpoints).where(eq(lbEndpoints.backendId, backendId));
    if (users.length > 0) {
      const names = users.map((u) => `${u.domain}${u.pathPrefix}`).join(", ");
      throw new ConflictException(`Backend ${backend.name} is used by ${users.length} endpoint(s) (${names}). Change or delete them first.`);
    }
    await this.db.delete(lbBackends).where(eq(lbBackends.id, backendId));
    return { id: backendId };
  }

  async listEndpoints(clusterId: string): Promise<LbEndpoint[]> {
    await this.clusterOrThrow(clusterId);
    const rows = await this.db
      .select({ endpoint: lbEndpoints, backendName: lbBackends.name })
      .from(lbEndpoints)
      .innerJoin(lbBackends, eq(lbBackends.id, lbEndpoints.backendId))
      .where(eq(lbEndpoints.clusterId, clusterId))
      .orderBy(asc(lbEndpoints.domain), asc(lbEndpoints.pathPrefix));
    // The reason HTTPS is off is read from the rows as they are now, not from the last apply: an endpoint that waits for a
    // certificate to reach every node must say so, even when no apply has run since.
    const certs = await this.db.select().from(lbCertificates).where(eq(lbCertificates.clusterId, clusterId));
    const nodeIds = (await this.db.select({ id: lbNodes.id }).from(lbNodes).where(eq(lbNodes.clusterId, clusterId))).map((n) => n.id);
    const routes = desiredRoutes(
      rows.map((r) => ({ id: r.endpoint.id, domain: r.endpoint.domain, aliases: r.endpoint.aliases, pathPrefix: r.endpoint.pathPrefix, backendName: r.backendName, https: r.endpoint.https, redirectHttp: r.endpoint.redirectHttp, certificateId: r.endpoint.certificateId })),
      certs.map((c) => ({ id: c.id, names: c.names, status: c.status, deployedEverywhere: nodeIds.every((id) => (c.nodeState ?? []).some((n) => n.nodeId === id && n.deployed)) })),
    );
    const notes = endpointNotes(routes);
    return rows.map((r) => {
      const out = toEndpoint(r.endpoint, r.backendName);
      const note = notes.get(r.endpoint.id) ?? null;
      return note && r.endpoint.https ? { ...out, lastError: note } : out;
    });
  }

  async createEndpoint(clusterId: string, input: LbEndpointInput): Promise<LbEndpoint> {
    await this.clusterOrThrow(clusterId);
    const backend = await this.backendInCluster(clusterId, input.backendId);
    await this.checkCertificate(clusterId, input);
    const aliases = await this.checkNames(clusterId, input);
    try {
      const [row] = await this.db
        .insert(lbEndpoints)
        .values({
          clusterId,
          domain: input.domain,
          aliases,
          pathPrefix: input.pathPrefix,
          backendId: input.backendId,
          https: input.https,
          redirectHttp: input.redirectHttp,
          certificateId: input.certificateId,
          state: "pending",
          updatedAt: new Date(),
        })
        .returning();
      return toEndpoint(row!, backend.name);
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(ENDPOINT_TAKEN);
      throw err;
    }
  }

  async updateEndpoint(endpointId: string, input: LbEndpointInput): Promise<LbEndpoint> {
    const current = await this.endpointOrThrow(endpointId);
    const backend = await this.backendInCluster(current.clusterId, input.backendId);
    await this.checkCertificate(current.clusterId, input);
    const aliases = await this.checkNames(current.clusterId, input, endpointId);
    try {
      const [row] = await this.db
        .update(lbEndpoints)
        .set({
          domain: input.domain,
          aliases,
          pathPrefix: input.pathPrefix,
          backendId: input.backendId,
          https: input.https,
          redirectHttp: input.redirectHttp,
          certificateId: input.certificateId,
          state: "pending",
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(lbEndpoints.id, endpointId))
        .returning();
      return toEndpoint(row!, backend.name);
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(ENDPOINT_TAKEN);
      throw err;
    }
  }

  /**
   * Removes the endpoint row. With `removeDns`, the DNS records Lampstand created for it are removed first; if any cannot be
   * removed the delete fails and the endpoint stays. The node keeps routing the host until the next apply removes it.
   */
  async deleteEndpoint(endpointId: string, removeDns: boolean): Promise<{ id: string }> {
    await this.endpointOrThrow(endpointId);
    if (removeDns) await this.dns.removeForEndpoint(endpointId);
    await this.db.delete(lbEndpoints).where(eq(lbEndpoints.id, endpointId));
    return { id: endpointId };
  }

  private async clusterOrThrow(clusterId: string): Promise<void> {
    const [row] = await this.db.select({ id: lbClusters.id }).from(lbClusters).where(eq(lbClusters.id, clusterId)).limit(1);
    if (!row) throw new NotFoundException("No such load balancer cluster");
  }

  private async backendOrThrow(backendId: string): Promise<BackendRow> {
    const [row] = await this.db.select().from(lbBackends).where(eq(lbBackends.id, backendId)).limit(1);
    if (!row) throw new NotFoundException("No such backend");
    return row;
  }

  private async backendInCluster(clusterId: string, backendId: string): Promise<BackendRow> {
    const [row] = await this.db
      .select()
      .from(lbBackends)
      .where(and(eq(lbBackends.id, backendId), eq(lbBackends.clusterId, clusterId)))
      .limit(1);
    if (!row) throw new BadRequestException("That backend is not in this cluster.");
    return row;
  }

  private async endpointOrThrow(endpointId: string): Promise<EndpointRow> {
    const [row] = await this.db.select().from(lbEndpoints).where(eq(lbEndpoints.id, endpointId)).limit(1);
    if (!row) throw new NotFoundException("No such endpoint");
    return row;
  }

  /**
   * No name may belong to two endpoints of a cluster with the same path (the database holds that for `domain` only).
   * Returns the further names without repeats.
   */
  private async checkNames(clusterId: string, input: LbEndpointInput, endpointId?: string): Promise<string[]> {
    const aliases = [...new Set(input.aliases)].filter((name) => name !== input.domain);
    const rows = await this.db.select().from(lbEndpoints).where(eq(lbEndpoints.clusterId, clusterId));
    const taken = new Set(rows.filter((r) => r.id !== endpointId && r.pathPrefix === input.pathPrefix).flatMap((r) => [r.domain, ...r.aliases]));
    const clash = [input.domain, ...aliases].find((name) => taken.has(name));
    if (clash) throw new ConflictException(`An endpoint for ${clash}${input.pathPrefix} already exists in this cluster.`);
    return aliases;
  }

  /** HTTPS needs a certificate of this cluster that covers the name. A certificate is optional otherwise, but must belong here. */
  private async checkCertificate(clusterId: string, input: LbEndpointInput): Promise<void> {
    if (input.https && !input.certificateId) throw new BadRequestException("HTTPS needs a certificate of this cluster that covers the name.");
    if (!input.certificateId) return;
    const [cert] = await this.db
      .select({ names: lbCertificates.names })
      .from(lbCertificates)
      .where(and(eq(lbCertificates.id, input.certificateId), eq(lbCertificates.clusterId, clusterId)))
      .limit(1);
    if (!cert) throw new BadRequestException("That certificate is not in this cluster.");
    const uncovered = [input.domain, ...input.aliases].filter((name) => !certificateCovers(cert.names, name));
    if (input.https && uncovered.length > 0) {
      throw new BadRequestException(`The certificate does not cover ${uncovered.join(", ")}.`);
    }
  }
}

function assertNotReserved(name: string): void {
  if (RESERVED_NAMES.includes(name.toLowerCase())) {
    throw new BadRequestException(`The name "${name}" is reserved for a frontend Lampstand creates.`);
  }
}
