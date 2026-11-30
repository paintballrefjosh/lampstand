import { Injectable } from "@nestjs/common";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import type { NodeConnection } from "../net/pinned";
import { DataplaneClient, type NodeStateStore, type NodeTransport } from "./dataplane-client";

/**
 * Makes Data Plane clients (docs/load-balancers.md). Callers ask for a node by id and get a client that reads the node's
 * connection (password decrypted) from the database and keeps the node's degraded mark in `lb_nodes.degraded`, so a restart
 * does not forget that a node must be resynced first. Nothing else builds a client.
 */
@Injectable()
export class DataplaneFactory {
  constructor(private readonly nodes: LoadBalancerNodes) {}

  /** A client for one node. Throws NotFound for an unknown node, and the decryption message when the stored password cannot be read. */
  async forNode(nodeId: string): Promise<DataplaneClient> {
    return this.fromConnection(await this.nodes.nodeConnection(nodeId));
  }

  /** A client for a connection the caller already has. `store` defaults to the node's row in the database. */
  fromConnection(connection: NodeConnection, store?: NodeStateStore, transport?: NodeTransport): DataplaneClient {
    return new DataplaneClient(connection, store ?? this.storeFor(connection.nodeId), transport);
  }

  /** The degraded mark of one node, kept in its row. */
  storeFor(nodeId: string): NodeStateStore {
    return {
      degradedReason: () => this.nodes.degradedReason(nodeId),
      setDegraded: (reason) => this.nodes.setDegraded(nodeId, reason),
    };
  }
}
