import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { LbCheckResult, LbNode, LbNodeCheck } from "@lampstand/shared";
import { ClusterJobs } from "../../cluster/cluster-jobs.service";
import { outboundBlockedMessage } from "../../net/outbound";
import { LoadBalancerNodes } from "../core/load-balancer-nodes.service";
import { DataplaneError } from "../dataplane/errors";
import type { DataplaneClient } from "../dataplane/dataplane-client";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { CertificateMismatchError, NodeRequestError } from "../net/pinned";
import { apiVersionResult, clusterVersionResult, haproxyVersionResult, worstStatus } from "./check-rules";

const DAY_MS = 24 * 60 * 60_000;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The node checks of docs/load-balancers.md, 3.2: reachability and the pinned certificate, credentials, the Data Plane API and
 * HAProxy versions, the runtime socket, storage, and whether the cluster's nodes agree on versions. A check contacts the node
 * and stores its result on the node (`lb_nodes.last_check`). The same checks run daily in the `loadbalancer-checks` job.
 */
@Injectable()
export class LoadBalancerChecks implements OnModuleInit {
  private readonly logger = new Logger(LoadBalancerChecks.name);

  constructor(
    private readonly nodes: LoadBalancerNodes,
    private readonly factory: DataplaneFactory,
    private readonly jobs: ClusterJobs,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "loadbalancer-checks", everyMs: DAY_MS, initialDelayMs: 5 * 60_000, run: () => this.checkAll() });
  }

  /** Checks one node, stores the result and returns the node. */
  async checkNode(nodeId: string): Promise<LbNode> {
    const degraded = await this.nodes.degradedReason(nodeId);
    const siblings = await this.nodes.siblingNodes(nodeId);
    const check = await this.runChecks(nodeId, siblings, degraded);
    return this.nodes.recordCheck(nodeId, check);
  }

  /** Every node of every cluster, one after another. A node that cannot be checked is logged and skipped. */
  async checkAll(): Promise<void> {
    for (const cluster of await this.nodes.listClusters()) {
      for (const node of cluster.nodes) {
        try {
          await this.checkNode(node.id);
        } catch (err) {
          this.logger.warn(`load balancer check of node ${node.id} failed: ${message(err)}`);
        }
      }
    }
  }

  private async runChecks(nodeId: string, siblings: LbNode[], degraded: string): Promise<LbNodeCheck> {
    const results: LbCheckResult[] = [];
    let haproxyVersion: string | null = null;
    let apiVersion: string | null = null;
    const finish = (): LbNodeCheck => ({
      checkedAt: new Date().toISOString(),
      status: worstStatus(results),
      haproxyVersion,
      apiVersion,
      results,
    });

    let client: DataplaneClient;
    try {
      client = await this.factory.forNode(nodeId);
    } catch (err) {
      // The stored password cannot be read (a restored backup under another AUTH_SECRET, or the node was removed).
      results.push({ key: "credentials", status: "fail", message: message(err) });
      return finish();
    }

    try {
      apiVersion = (await client.apiInfo()).version;
    } catch (err) {
      results.push(this.reachFailure(err));
      return finish();
    }
    results.push(apiVersionResult(apiVersion));

    try {
      haproxyVersion = (await client.runtimeInfo()).version;
      results.push({ key: "runtime", status: "ok", message: "The runtime socket answers." });
      results.push(haproxyVersionResult(haproxyVersion));
    } catch (err) {
      results.push({ key: "runtime", status: "fail", message: `The runtime socket did not answer: ${message(err)}` });
      results.push({ key: "haproxy_version", status: "fail", message: "The HAProxy version could not be read (the runtime socket did not answer)." });
    }

    results.push(await this.storageResult(client));

    const others = siblings.map((s) => ({ name: s.name, haproxy: s.lastCheck?.haproxyVersion ?? null, api: s.lastCheck?.apiVersion ?? null }));
    results.push(clusterVersionResult({ haproxy: haproxyVersion, api: apiVersion }, others));

    if (degraded !== "") {
      results.push({ key: "reload", status: "warn", message: `The last reload failed (${degraded}). The next change resyncs this node first.` });
    }
    return finish();
  }

  private async storageResult(client: DataplaneClient): Promise<LbCheckResult> {
    const [maps, certificates] = await Promise.all([
      client.listStorageMaps().then(() => null, (err: unknown) => message(err)),
      client.listCertificates().then(() => null, (err: unknown) => message(err)),
    ]);
    const problems: string[] = [];
    if (maps !== null) problems.push(`map storage: ${maps}`);
    if (certificates !== null) problems.push(`certificate storage: ${certificates}`);
    if (problems.length === 0) return { key: "storage", status: "ok", message: "Map and certificate storage answer." };
    return {
      key: "storage",
      status: "fail",
      message: `Storage is not available (${problems.join("; ")}). Check the maps_dir and ssl_certs_dir settings of the Data Plane API.`,
    };
  }

  /** What a failed first request means: the connection, the pinned certificate, the credentials or a missing API. */
  private reachFailure(err: unknown): LbCheckResult {
    if (err instanceof CertificateMismatchError) return { key: "certificate", status: "fail", message: err.message };
    const blocked = outboundBlockedMessage(err);
    if (blocked) return { key: "connection", status: "fail", message: blocked };
    if (err instanceof NodeRequestError) return { key: "connection", status: "fail", message: err.message };
    if (err instanceof DataplaneError) {
      if (err.status === 401 || err.status === 403) {
        return { key: "credentials", status: "fail", message: `The Data Plane API refused the user name or password (HTTP ${err.status}).` };
      }
      return {
        key: "api_version",
        status: "fail",
        message: `The Data Plane API did not answer as expected (HTTP ${err.status}: ${err.message}). Check that it is installed and listening on this address.`,
      };
    }
    return { key: "connection", status: "fail", message: `The node could not be checked: ${message(err)}` };
  }
}
