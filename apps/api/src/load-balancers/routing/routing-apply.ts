import type { ClusterLease } from "../shared/cluster-lease";
import type { LbApply } from "@lampstand/shared";
import type { NodeSnapshot, NodeTarget } from "./routing-model";
import type { PlanOutput } from "./routing-model";

/**
 * The apply (docs/load-balancers.md, section 5 and 11): node by node in apply order, storage first and then one transaction
 * per node. After a node the health is read and the node's own configuration is compared with the plan; a difference, a
 * health other than "up" or any error fails the apply. Then every node the apply touched (the failed one included) gets back
 * the configuration it had before, read at the start, and the run says whether that worked.
 *
 * This file has no HTTP or database code: the caller provides the node operations (`ApplyPorts.ops`), the comparison
 * (`verify`), the storage of the run (`ApplyStore`) and the cluster lease. Tests drive it with fakes.
 */

/** What one node needs for an apply. The Data Plane adapter is routing-node-ops.ts. */
export interface ApplyNodeOps {
  rawConfig(): Promise<string>;
  /** Creates the map and certificate the target lacks. Storage is read at the next reload, so this comes before `transact`. */
  ensureStorage(target: NodeTarget): Promise<void>;
  /** The structural changes, in one transaction (nothing when there are none). */
  transact(target: NodeTarget): Promise<void>;
  /** Posts a saved configuration back and waits for its reload. */
  restore(raw: string): Promise<void>;
  health(): Promise<string>;
  snapshot(): Promise<NodeSnapshot>;
}

export interface ApplyStore {
  /** The configuration of every touched node as it was before the apply. The store encrypts it. */
  saveRevert(applyId: string, raws: Record<string, string>): Promise<void>;
  writeLog(applyId: string, log: LbApply["log"]): Promise<void>;
  finish(applyId: string, status: LbApply["status"], error: string | null): Promise<void>;
  /** Success only: the managed items per node, and the endpoints' states. */
  markApplied(clusterId: string, applied: Record<string, Record<string, string>>, endpoints: EndpointState[]): Promise<void>;
}

export interface EndpointState {
  id: string;
  state: "live" | "error";
  lastError: string | null;
}

export interface ApplyPorts {
  ops(nodeId: string): Promise<ApplyNodeOps>;
  /** The changes that would still be needed on the node with this snapshot; empty when it matches the plan. */
  verify(nodeId: string, snapshot: NodeSnapshot): string[];
  store: ApplyStore;
}

export interface ApplyRun {
  applyId: string;
  clusterId: string;
  plan: PlanOutput;
  endpoints: EndpointState[];
  lease: ClusterLease;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function hasWork(t: NodeTarget): boolean {
  return (
    t.mapMissing ||
    t.certMissing ||
    t.frontends.length > 0 ||
    t.backends.length > 0 ||
    t.servers.length > 0 ||
    t.httpRules.length > 0 ||
    t.switchRules.length > 0
  );
}

/** Runs the apply to its end and returns the final status. Never throws: every failure is written to the run. */
export async function runApply(run: ApplyRun, ports: ApplyPorts): Promise<LbApply["status"]> {
  const log: LbApply["log"] = [];
  const say = async (nodeId: string | null, message: string): Promise<void> => {
    log.push({ ts: new Date().toISOString(), nodeId, message });
    await ports.store.writeLog(run.applyId, [...log]);
  };
  const finish = async (status: LbApply["status"], error: string | null): Promise<LbApply["status"]> => {
    await ports.store.finish(run.applyId, status, error);
    return status;
  };

  const targets = run.plan.targets;
  const ops = new Map<string, ApplyNodeOps>();
  const raws: Record<string, string> = {};
  try {
    for (const t of targets) {
      const nodeOps = await ports.ops(t.nodeId);
      ops.set(t.nodeId, nodeOps);
      raws[t.nodeId] = await nodeOps.rawConfig();
    }
    await ports.store.saveRevert(run.applyId, raws);
    await say(null, `read the configuration of ${targets.length} node(s) to keep it for a revert`);
  } catch (err) {
    const message = errorText(err);
    await say(null, `could not read the nodes before the apply: ${message}`);
    return finish("failed", `The nodes could not be read before the apply: ${message}`);
  }

  const changed: string[] = [];
  for (const t of targets) {
    if (!run.lease.held()) {
      await say(t.nodeId, "the cluster lock was lost, so the apply stopped before this node; nodes already changed were not reverted");
      return finish("failed", "The cluster lock was lost during the apply. The nodes already changed were left as they are.");
    }
    if (!hasWork(t)) {
      await say(t.nodeId, "no change needed");
      continue;
    }
    const nodeOps = ops.get(t.nodeId)!;
    changed.push(t.nodeId);
    try {
      await say(t.nodeId, "applying");
      await nodeOps.ensureStorage(t);
      await nodeOps.transact(t);
      const health = await nodeOps.health();
      if (health !== "up") throw new Error(`HAProxy reports the node as ${health}`);
      const remaining = ports.verify(t.nodeId, await nodeOps.snapshot());
      if (remaining.length > 0) throw new Error(`the node does not match the plan after the change: ${remaining.slice(0, 5).join("; ")}`);
      await say(t.nodeId, "applied and checked");
    } catch (err) {
      const message = errorText(err);
      await say(t.nodeId, `failed: ${message}`);
      const notReverted: string[] = [];
      for (const id of [...changed].reverse()) {
        try {
          await ops.get(id)!.restore(raws[id]!);
          await say(id, "put back the previous configuration");
        } catch (revertErr) {
          notReverted.push(id);
          await say(id, `revert failed: ${errorText(revertErr)}`);
        }
      }
      if (notReverted.length > 0) {
        return finish("revert_failed", `${message}. Reverting failed on ${notReverted.length} node(s); check them before applying again (the apply log says why).`);
      }
      return finish("reverted", `${message}. Every node that changed was put back to its previous configuration.`);
    }
  }

  const applied: Record<string, Record<string, string>> = {};
  for (const t of targets) applied[t.nodeId] = t.items;
  await ports.store.markApplied(run.clusterId, applied, run.endpoints);
  await say(null, "apply finished");
  return finish("succeeded", null);
}
