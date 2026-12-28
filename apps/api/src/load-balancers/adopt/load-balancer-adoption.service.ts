import { BadGatewayException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { LbAdoptable, LbAdoptInput, LbAdoptResult } from "@lampstand/shared";
import { dbErrorCode } from "@lampstand/shared/db";
import { DB, type Db } from "../../db/db.module";
import { SearchService } from "../../search/search.service";
import { lbBackends, lbEndpoints } from "../../db/schema";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { withClusterLease } from "../shared/cluster-lease";
import { analyseAdoption, routeKey, type AdoptAnalysis, type AdoptNodeText, type AdoptUnreadable } from "./adoption-analysis";

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Adoption (docs/load-balancers.md, phase 5): reads the nodes and inserts the backends and routes the person chose as
 * managed objects. Only rows are written here. Nothing on a node changes; the first apply later writes the managed form.
 */
@Injectable()
export class LoadBalancerAdoption {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly nodes: LoadBalancerNodes,
    private readonly factory: DataplaneFactory,
    private readonly search: SearchService,
  ) {}

  /** What the cluster's nodes run that could be adopted. */
  async adoptable(clusterId: string): Promise<LbAdoptable> {
    return (await this.analyze(clusterId)).adoptable;
  }

  /**
   * Adopts the chosen objects. The choice is checked again against a fresh read of the nodes, so a list from earlier is
   * never trusted. Runs under the cluster lease, so an apply cannot interleave with it.
   */
  async adopt(clusterId: string, input: LbAdoptInput): Promise<LbAdoptResult> {
    await this.nodes.clusterRow(clusterId);
    return withClusterLease(this.db, clusterId, async () => {
      const analysis = await this.analyze(clusterId);
      const skipped: LbAdoptResult["skipped"] = [];
      const backendIds = new Map<string, string>();
      for (const row of await this.db.select({ id: lbBackends.id, name: lbBackends.name }).from(lbBackends).where(eq(lbBackends.clusterId, clusterId))) {
        backendIds.set(row.name, row.id);
      }

      let adoptedBackends = 0;
      let adoptedRoutes = 0;
      const chosenBackends = [...new Set(input.backends)];
      const chosenRoutes = input.routes;
      try {
        await this.db.transaction(async (tx) => {
          for (const name of chosenBackends) {
            const object = `backend ${name}`;
            const row = analysis.adoptable.backends.find((b) => b.name === name);
            if (!row) skipped.push({ object, reason: "there is no such backend on the nodes" });
            else if (row.managed) skipped.push({ object, reason: "Lampstand already manages it" });
            else if (!row.supported || !row.backend) skipped.push({ object, reason: row.reason ?? "not supported" });
            else {
              const [inserted] = await tx
                .insert(lbBackends)
                .values({
                  clusterId,
                  name: row.backend.name,
                  balance: row.backend.balance,
                  healthCheck: row.backend.healthCheck,
                  tls: row.backend.tls,
                  servers: row.backend.servers,
                })
                .returning({ id: lbBackends.id });
              backendIds.set(name, inserted!.id);
              adoptedBackends++;
            }
          }

          for (const route of chosenRoutes) {
            const object = `route ${route.domain}${route.pathPrefix}`;
            const key = routeKey(route.domain, route.pathPrefix);
            const row = analysis.adoptable.routes.find((r) => r.domain === route.domain && r.pathPrefix === route.pathPrefix);
            const detail = analysis.routeDetails.get(key);
            if (!row) skipped.push({ object, reason: "there is no such route on the nodes" });
            else if (row.managed) skipped.push({ object, reason: "Lampstand already manages it" });
            else if (!row.supported || !detail) skipped.push({ object, reason: row.reason ?? "not supported" });
            else {
              const backendId = backendIds.get(detail.backend);
              if (!backendId) {
                skipped.push({ object, reason: `its backend ${detail.backend} is neither adopted nor managed` });
                continue;
              }
              // The route is already live on every node (the analysis found it identical on all of them): state "live".
              // No certificate is linked: an HTTPS route adopted here is served by what the node has until a certificate is chosen.
              await tx.insert(lbEndpoints).values({
                clusterId,
                domain: detail.domain,
                pathPrefix: detail.pathPrefix,
                backendId,
                https: detail.https,
                redirectHttp: detail.redirectHttp,
                certificateId: null,
                state: "live",
                lastError: null,
              });
              adoptedRoutes++;
            }
          }
        });
      } catch (err) {
        if (dbErrorCode(err) === "23505") throw new ConflictException("An object with that name or route was added while adopting. Check the cluster and try again.");
        throw err;
      }
      if (adoptedBackends + adoptedRoutes > 0) this.search.loadBalancersChanged();
      return { adoptedBackends, adoptedRoutes, skipped };
    });
  }

  /** Reads every node (apply order) and analyzes what they run against what Lampstand already manages. */
  private async analyze(clusterId: string): Promise<AdoptAnalysis> {
    const cluster = await this.nodes.getCluster(clusterId);
    const readable: AdoptNodeText[] = [];
    const unreadable: AdoptUnreadable[] = [];
    for (const node of cluster.nodes) {
      try {
        const client = await this.factory.forNode(node.id);
        readable.push({ nodeId: node.id, name: node.name, text: await client.rawConfig() });
      } catch (err) {
        unreadable.push({ nodeId: node.id, name: node.name, message: message(err) });
      }
    }
    if (readable.length === 0) throw new BadGatewayException("No node of this cluster could be read, so there is nothing to adopt.");

    const managedBackends = new Set(
      (await this.db.select({ name: lbBackends.name }).from(lbBackends).where(eq(lbBackends.clusterId, clusterId))).map((r) => r.name),
    );
    const managedRoutes = new Set(
      (
        await this.db
          .select({ domain: lbEndpoints.domain, aliases: lbEndpoints.aliases, pathPrefix: lbEndpoints.pathPrefix })
          .from(lbEndpoints)
          .where(eq(lbEndpoints.clusterId, clusterId))
      ).flatMap((r) => [r.domain, ...r.aliases].map((name) => routeKey(name, r.pathPrefix))),
    );
    return analyseAdoption({ readable, unreadable, managedBackends, managedRoutes });
  }
}
