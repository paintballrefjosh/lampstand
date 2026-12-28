import { Injectable } from "@nestjs/common";
import type { LbClusterDifferences, LbNodeConfig, LbNodeStatus, LbServerStatus } from "@lampstand/shared";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { NodeRequestError } from "../net/pinned";
import { compareNodeConfigs, redactConfig } from "./config-text";

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * What a node is doing and how it is set up, read from the node (docs/load-balancers.md, phase 1). Nothing here changes a node.
 * The configuration is always shown redacted (`redactConfig`); the differences compare the real content and show redacted lines.
 */
@Injectable()
export class LoadBalancerReads {
  constructor(
    private readonly nodes: LoadBalancerNodes,
    private readonly factory: DataplaneFactory,
  ) {}

  /** Frontends and backends with their status, and each backend's servers (a server shows drain or maint when set). */
  async status(nodeId: string): Promise<LbNodeStatus> {
    const client = await this.factory.forNode(nodeId);
    const stats = await client.nativeStats();
    const frontends = stats.stats
      .filter((s) => s.type === "frontend")
      .map((s) => ({ name: s.name, status: text(s.stats.status), sessions: number(s.stats.scur) }));
    const backends: LbNodeStatus["backends"] = [];
    for (const backend of stats.stats.filter((s) => s.type === "backend")) {
      const servers: LbServerStatus[] = [];
      for (const server of await client.listRuntimeServers(backend.name)) {
        servers.push({
          name: server.name,
          address: server.address,
          port: server.port,
          status: server.admin_state !== "ready" ? server.admin_state : server.operational_state,
        });
      }
      backends.push({ name: backend.name, status: text(backend.stats.status), servers });
    }
    return { fetchedAt: new Date().toISOString(), frontends, backends };
  }

  /** The node's configuration file, redacted, with the Data Plane API's configuration version. */
  async config(nodeId: string): Promise<LbNodeConfig> {
    const client = await this.factory.forNode(nodeId);
    const [version, raw] = await Promise.all([client.configVersion(), client.rawConfig()]);
    return { fetchedAt: new Date().toISOString(), version, text: redactConfig(raw) };
  }

  /**
   * Compares the configuration of every node in a cluster section by section. A node that cannot be read is listed in
   * `errors`; the comparison needs two readable nodes.
   */
  async differences(clusterId: string): Promise<LbClusterDifferences> {
    const cluster = await this.nodes.getCluster(clusterId);
    const readable: { nodeId: string; text: string }[] = [];
    const errors: { nodeId: string; message: string }[] = [];
    for (const node of cluster.nodes) {
      try {
        const client = await this.factory.forNode(node.id);
        readable.push({ nodeId: node.id, text: await client.rawConfig() });
      } catch (err) {
        errors.push({ nodeId: node.id, message: err instanceof NodeRequestError ? err.message : message(err) });
      }
    }
    const comparable = readable.length >= 2;
    const found = comparable ? compareNodeConfigs(readable) : [];
    return {
      fetchedAt: new Date().toISOString(),
      comparable,
      identical: comparable && found.length === 0,
      errors,
      differences: found.map((d) => ({
        section: d.section,
        nodes: d.nodes.map((n) => ({ nodeId: n.nodeId, present: n.present, text: n.lines.join("\n"), changedLines: n.changed })),
      })),
    };
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "unknown";
}

function number(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}
