import { Inject, Injectable } from "@nestjs/common";
import type { LbServerStateInput, LbServerStateResult } from "@lampstand/shared";
import { DB, type Db } from "../../db/db.module";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { withClusterLease } from "../shared/cluster-lease";
import { setServerStateOnNode } from "./server-state";

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Drain, take out of service or return a server, on every node of a cluster, one node after another. */
@Injectable()
export class LoadBalancerServerState {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly nodes: LoadBalancerNodes,
    private readonly factory: DataplaneFactory,
  ) {}

  async setState(clusterId: string, input: LbServerStateInput): Promise<LbServerStateResult> {
    const cluster = await this.nodes.getCluster(clusterId);
    return withClusterLease(this.db, clusterId, async (lease) => {
      const nodes: LbServerStateResult["nodes"] = [];
      for (const node of cluster.nodes) {
        if (!lease.held()) {
          nodes.push({ nodeId: node.id, ok: false, error: "The change lease was lost before this node; it was not changed." });
          continue;
        }
        try {
          const client = await this.factory.forNode(node.id);
          const outcome = await setServerStateOnNode(client, input);
          nodes.push({ nodeId: node.id, ok: outcome.ok, error: outcome.error });
        } catch (err) {
          nodes.push({ nodeId: node.id, ok: false, error: message(err) });
        }
      }
      return { nodes };
    });
  }
}
