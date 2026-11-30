import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import {
  contactHostProblem,
  type LbCluster,
  type LbClusterInput,
  type LbClusterUpdate,
  type LbNode,
  type LbNodeInput,
  type LbNodeUpdate,
} from "@lampstand/shared";
import { dbErrorCode } from "@lampstand/shared/db";
import { DB, type Db } from "../../db/db.module";
import { lbClusters, lbNodes } from "../../db/schema";
import { decryptStoredSecret, encryptSecret } from "../../settings/crypto";
import type { NodeConnection } from "../net/pinned";
import type { LbNodeCheck } from "@lampstand/shared";

export type LbClusterRow = typeof lbClusters.$inferSelect;
export type LbNodeRow = typeof lbNodes.$inferSelect;

/** The password is never returned: every node says "[saved]" in its place. */
export function toLbNode(row: LbNodeRow): LbNode {
  return {
    id: row.id,
    clusterId: row.clusterId,
    name: row.name,
    apiUrl: row.apiUrl,
    username: row.username,
    password: "[saved]",
    tlsFingerprint: row.tlsFingerprint,
    position: row.position,
    lastCheck: row.lastCheck ?? null,
  };
}

/** Nodes sorted by apply order, then name. */
export function toLbCluster(row: LbClusterRow, nodes: LbNodeRow[]): LbCluster {
  const sorted = [...nodes].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  return {
    id: row.id,
    name: row.name,
    virtualIp: row.virtualIp,
    publicAddress: row.publicAddress,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    nodes: sorted.map(toLbNode),
  };
}

const CLUSTER_NAME_TAKEN = "A load balancer cluster with that name already exists.";

/** A host name or address from an https API address, judged by the shared rules (no loopback, link-local or stack names). */
function assertAddressAllowed(apiUrl: string): void {
  const host = new URL(apiUrl).hostname.replace(/^\[|\]$/g, "");
  const problem = contactHostProblem(host, { allowShortNames: true });
  if (problem) throw new BadRequestException(problem);
}

/**
 * Clusters and their nodes (docs/load-balancers.md). This is the only place that reads or writes the `lb_clusters` and
 * `lb_nodes` rows. Passwords are stored encrypted (`enc:v1:`) and leave only through `nodeConnection`, which the
 * node client uses; no route returns them.
 */
@Injectable()
export class LoadBalancerNodes {
  constructor(@Inject(DB) private readonly db: Db) {}

  async listClusters(): Promise<LbCluster[]> {
    const clusters = await this.db.select().from(lbClusters).orderBy(asc(lbClusters.name));
    const nodes = await this.db.select().from(lbNodes);
    return clusters.map((c) => toLbCluster(c, nodes.filter((n) => n.clusterId === c.id)));
  }

  async getCluster(id: string): Promise<LbCluster> {
    const row = await this.clusterRow(id);
    const nodes = await this.db.select().from(lbNodes).where(eq(lbNodes.clusterId, id));
    return toLbCluster(row, nodes);
  }

  async clusterRow(id: string): Promise<LbClusterRow> {
    const [row] = await this.db.select().from(lbClusters).where(eq(lbClusters.id, id)).limit(1);
    if (!row) throw new NotFoundException("No such load balancer cluster");
    return row;
  }

  async getNode(id: string): Promise<LbNode> {
    return toLbNode(await this.nodeRow(id));
  }

  async nodeRow(id: string): Promise<LbNodeRow> {
    const [row] = await this.db.select().from(lbNodes).where(eq(lbNodes.id, id)).limit(1);
    if (!row) throw new NotFoundException("No such load balancer node");
    return row;
  }

  /**
   * What the node client needs to reach one node, with the password decrypted. Throws when the password cannot be read
   * (a restored backup under another AUTH_SECRET): the message says to enter it again.
   */
  async nodeConnection(nodeId: string): Promise<NodeConnection> {
    const row = await this.nodeRow(nodeId);
    return {
      nodeId: row.id,
      apiUrl: row.apiUrl,
      username: row.username,
      password: decryptStoredSecret(row.passwordEnc, `password of the load balancer node "${row.name}"`),
      tlsFingerprint: row.tlsFingerprint,
    };
  }

  async createCluster(input: LbClusterInput): Promise<LbCluster> {
    try {
      const [row] = await this.db
        .insert(lbClusters)
        .values({ name: input.name, virtualIp: input.virtualIp, publicAddress: input.publicAddress, notes: input.notes })
        .returning();
      return toLbCluster(row!, []);
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(CLUSTER_NAME_TAKEN);
      throw err;
    }
  }

  async updateCluster(id: string, patch: LbClusterUpdate): Promise<LbCluster> {
    await this.clusterRow(id);
    try {
      await this.db
        .update(lbClusters)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(lbClusters.id, id));
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException(CLUSTER_NAME_TAKEN);
      throw err;
    }
    return this.getCluster(id);
  }

  /** Its nodes go too (the foreign key cascades). */
  async deleteCluster(id: string): Promise<{ id: string }> {
    await this.clusterRow(id);
    await this.db.delete(lbClusters).where(eq(lbClusters.id, id));
    return { id };
  }

  async createNode(clusterId: string, input: LbNodeInput): Promise<LbNode> {
    await this.clusterRow(clusterId);
    if (input.password === "[saved]") throw new BadRequestException("Enter the node's password; [saved] is only for keeping the stored one.");
    assertAddressAllowed(input.apiUrl);
    const [row] = await this.db
      .insert(lbNodes)
      .values({
        clusterId,
        name: input.name,
        apiUrl: input.apiUrl,
        username: input.username,
        passwordEnc: encryptSecret(input.password),
        tlsFingerprint: input.tlsFingerprint,
        position: input.position,
        updatedAt: new Date(),
      })
      .returning();
    return toLbNode(row!);
  }

  /**
   * Changing the address, user name or pinned certificate needs the password entered again, so the stored one is never
   * sent to an address, user or server the person did not type it for. "[saved]" (or no password) keeps the stored one.
   */
  async updateNode(nodeId: string, patch: LbNodeUpdate): Promise<LbNode> {
    const current = await this.nodeRow(nodeId);
    const addressChanged = patch.apiUrl !== undefined && patch.apiUrl !== current.apiUrl;
    const userChanged = patch.username !== undefined && patch.username !== current.username;
    const passwordGiven = patch.password !== undefined && patch.password !== "[saved]";
    // A new fingerprint means trusting another certificate, which could be another server: the same rule applies.
    const certificateChanged = patch.tlsFingerprint !== undefined && patch.tlsFingerprint !== current.tlsFingerprint;
    if ((addressChanged || userChanged || certificateChanged) && !passwordGiven) {
      throw new BadRequestException("Enter the password again: the address, user name or certificate changed.");
    }
    if (patch.apiUrl !== undefined) assertAddressAllowed(patch.apiUrl);

    const values: Partial<typeof lbNodes.$inferInsert> = { updatedAt: new Date() };
    if (patch.name !== undefined) values.name = patch.name;
    if (patch.apiUrl !== undefined) values.apiUrl = patch.apiUrl;
    if (patch.username !== undefined) values.username = patch.username;
    if (patch.tlsFingerprint !== undefined) values.tlsFingerprint = patch.tlsFingerprint;
    if (patch.position !== undefined) values.position = patch.position;
    if (passwordGiven) values.passwordEnc = encryptSecret(patch.password!);
    await this.db.update(lbNodes).set(values).where(eq(lbNodes.id, nodeId));
    return this.getNode(nodeId);
  }

  /** "" when the node is healthy, else why it must be resynced before its next change (set by the Data Plane client). */
  async degradedReason(nodeId: string): Promise<string> {
    return (await this.nodeRow(nodeId)).degraded;
  }

  async setDegraded(nodeId: string, reason: string): Promise<void> {
    await this.db
      .update(lbNodes)
      .set({ degraded: reason.slice(0, 1000) })
      .where(eq(lbNodes.id, nodeId));
  }

  /** Stores the result of a node check (what the node's page shows as its last check). */
  async recordCheck(nodeId: string, check: LbNodeCheck): Promise<LbNode> {
    await this.db
      .update(lbNodes)
      .set({ lastCheck: check, updatedAt: new Date() })
      .where(eq(lbNodes.id, nodeId));
    return this.getNode(nodeId);
  }

  /** The other nodes of the node's cluster, in apply order. */
  async siblingNodes(nodeId: string): Promise<LbNode[]> {
    const row = await this.nodeRow(nodeId);
    const cluster = await this.getCluster(row.clusterId);
    return cluster.nodes.filter((n) => n.id !== nodeId);
  }

  async deleteNode(nodeId: string): Promise<{ id: string }> {
    await this.nodeRow(nodeId);
    await this.db.delete(lbNodes).where(eq(lbNodes.id, nodeId));
    return { id: nodeId };
  }
}
