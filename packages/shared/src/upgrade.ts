/**
 * Upgrades from the web interface (docs/upgrade-gui.md): what the supervisor reports, what the page shows, and the pure
 * rules both sides use.
 */
import { z } from "zod";
import { trimTrailingSlashes } from "./text";

/** A supervisor that has not written for this long is not there. */
export const UPGRADE_AGENT_LIVE_SEC = 60;
/** The log kept with a step (the end of it). */
export const UPGRADE_LOG_MAX = 200_000;
/** Free space below this blocks an upgrade: the new images need a few GB. */
export const UPGRADE_MIN_FREE_MB = 4096;

export const UPGRADE_STEP_STATES = ["queued", "running", "succeeded", "rolled_back", "failed", "interrupted", "canceled"] as const;
export type UpgradeStepState = (typeof UPGRADE_STEP_STATES)[number];
export type UpgradeKind = "upgrade" | "rollback";

export const isOpenUpgradeState = (s: string): boolean => s === "queued" || s === "running";

/**
 * What an updater can do, sent with its report. 2: it waits for its turn in a rollout of several nodes. A node whose
 * updater is older would start at once, so a cluster is refused until every node has at least this.
 */
export const UPGRADE_PROTOCOL = 2;
/** A running step whose updater has been silent this long can be given up on (its node is gone). */
export const UPGRADE_GIVE_UP_SEC = 10 * 60;

/** The state of a step from the exit status of scripts/upgrade.sh. */
export function upgradeStateForExit(code: number): UpgradeStepState {
  if (code === 0) return "succeeded";
  return code === 3 ? "rolled_back" : "failed";
}

export interface UpgradeTarget {
  commit: string;
  version: string | null;
  /** True when this commit passed CI; false when that could not be read (not GitHub, no Actions). */
  ciChecked: boolean;
  commits: number;
  migrations: number;
  newSettings: string[];
  infraChanged: boolean;
  images: "build" | "pull";
}

export interface UpgradeAgentReport {
  protocol?: number;
  checkedAt: string;
  /** The checkout's `origin`, as configured. */
  origin: string;
  head: string;
  /** The first changed file of a checkout with local changes. */
  dirty: string | null;
  freeMb: number | null;
  rollbackTo: { commit: string; version: string | null } | null;
  target: UpgradeTarget | null;
  /**
   * An upgrade that did not finish: the checkout is ahead of what the containers run, or the node was left drained.
   * `target` then finishes it. Absent from an older updater.
   */
  unfinished?: boolean;
  /** Why the last look failed. */
  error: string | null;
}

export interface UpgradeBlocker {
  id: string;
  /** Why the button is off. */
  reason: string;
  /** What to do about it. */
  fix: string;
  link?: { label: string; href: string };
}

export interface UpgradeRollout {
  id: string;
  kind: UpgradeKind;
  state: UpgradeStepState;
  targetCommit: string | null;
  requestedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** In the order the nodes are done. `stalled`: running, but that node's updater has stopped reporting. */
  steps: Array<{ nodeId: string; state: UpgradeStepState; phase: string | null; log: string; stalled: boolean }>;
}

export interface UpgradeStatus {
  /** The version on offer and the one to go back to, over all app nodes; null when upgrades are off. */
  plan: UpgradePlan | null;
  blockers: UpgradeBlocker[];
  rollout: UpgradeRollout | null;
  /** The build the node that answered runs; it changes when an upgrade has taken effect. */
  runningBuild: string | null;
  /** What this person must type to start one. */
  confirmWith: "password" | "code";
}

const confirm = { password: z.string().max(1000).optional(), code: z.string().max(20).optional() };
export const startUpgradeSchema = z.object({
  target: z.string().regex(/^[0-9a-f]{40}$/),
  acceptUnchecked: z.boolean().optional(),
  ...confirm,
});
export const rollbackUpgradeSchema = z.object(confirm);
export type StartUpgradeInput = z.infer<typeof startUpgradeSchema>;
export type RollbackUpgradeInput = z.infer<typeof rollbackUpgradeSchema>;

/** One spelling for the ways a repository address is written, so only a different repository is a mismatch. */
export function normalizeRepositoryUrl(url: string): string {
  let u = url.trim();
  const scp = /^(?:[^@/\s]+@)?([^/:\s]+):(?!\/\/)(.+)$/.exec(u);
  if (scp && !u.includes("://")) u = `https://${scp[1]}/${scp[2]}`;
  u = u.replace(/^(ssh|git|http|https):\/\/(?:[^@/]*@)?/i, "https://");
  u = trimTrailingSlashes(trimTrailingSlashes(u).replace(/\.git$/i, ""));
  return u.toLowerCase();
}

/** "owner/name" for a github.com address, else null (CI results are only read from GitHub). */
export function githubRepositoryPath(url: string): string | null {
  return /^https:\/\/github\.com\/([a-z0-9._-]+\/[a-z0-9._-]+)$/.exec(normalizeRepositoryUrl(url))?.[1] ?? null;
}

/** One app node as the planner sees it: `report` is null when its updater is not there or has not looked yet. */
export interface UpgradeNode {
  nodeId: string;
  /** Heartbeating as an app node. */
  live: boolean;
  /** Its updater is heartbeating. */
  updater: boolean;
  report: UpgradeAgentReport | null;
}

export interface UpgradePlan {
  blockers: UpgradeBlocker[];
  target: UpgradeTarget | null;
  rollbackTo: { commit: string; version: string | null } | null;
  /** The nodes to upgrade and to take back, in order. */
  upgrade: string[];
  rollback: string[];
  /** Nodes where an earlier upgrade did not finish; they are in `upgrade`. */
  unfinished: string[];
  nodes: Array<{ nodeId: string; head: string | null }>;
}

const ENABLE = "add UPGRADE_FROM_UI=yes to .env, then run scripts/compose.sh --prod up -d --build";

/**
 * What an upgrade over these nodes would do, and everything about them that stands in the way (docs/upgrade-gui.md,
 * 7.1-7.3). Every app node has to take part: one that is left out would keep running the old version unnoticed.
 */
export function planUpgrade(all: readonly UpgradeNode[], repository: string): UpgradePlan {
  const nodes = [...all].sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));
  const cluster = nodes.length > 1;
  const plan: UpgradePlan = {
    blockers: [],
    target: null,
    rollbackTo: null,
    upgrade: [],
    rollback: [],
    unfinished: [],
    nodes: nodes.map((n) => ({ nodeId: n.nodeId, head: n.report?.head || null })),
  };
  const block = (id: string, reason: string, fix: string, link?: UpgradeBlocker["link"]) => plan.blockers.push({ id, reason, fix, ...(link ? { link } : {}) });
  if (!nodes.some((n) => n.updater)) {
    block("off", "Upgrades from this page are not turned on for this server.", `On ${cluster ? "every node" : "the server"}, ${ENABLE}.`);
    return plan;
  }

  for (const n of nodes) {
    // With one node "the server" needs no name.
    const id = (kind: string) => (cluster ? `${kind}:${n.nodeId}` : kind);
    const at = cluster ? `Node ${n.nodeId}: ` : "";
    const where = cluster ? `on ${n.nodeId}` : "on the server";
    if (!n.live) {
      block(id("down"), `${at}it was here recently and is not answering now.`, "Bring it back before upgrading, or remove it from the cluster and wait a day.");
      continue;
    }
    if (!n.updater) {
      block(id("off"), `${at}upgrades from this page are not turned on there.`, `There, ${ENABLE}.`);
      continue;
    }
    const r = n.report;
    if (!r) {
      block(id("starting"), `${at}the updater has just started and is still looking at the checkout.`, "Wait a minute.");
      continue;
    }
    if (cluster && (r.protocol ?? 1) < UPGRADE_PROTOCOL) {
      block(id("old"), `${at}it runs an older updater, which cannot take turns with the other nodes.`, "Upgrade the cluster once with scripts/upgrade-cluster.sh.");
    }
    if (r.error) block(id("error"), `${at}the updater could not look for a newer version: ${r.error}`, "Fix that there; it looks again within five minutes.");
    if (r.origin && normalizeRepositoryUrl(repository) !== normalizeRepositoryUrl(r.origin)) {
      block(
        id("origin"),
        `${at}the update repository setting is ${repository}, but upgrades come from the checkout ${where}, which follows ${r.origin}.`,
        `Change the setting back to ${r.origin}, or to switch where upgrades come from, run git remote set-url origin ${repository} in the checkout ${cluster ? "on every node" : "on the server"}.`,
        { label: "Open the setting", href: "/admin/settings/site/updates" },
      );
    }
    if (r.dirty) block(id("dirty"), `${at}the checkout ${where} has local changes (${r.dirty}).`, "Commit or stash them there: an upgrade runs exactly the version it names.");
    if (r.freeMb !== null && r.freeMb < UPGRADE_MIN_FREE_MB) {
      block(id("disk"), `${at}only ${r.freeMb} MB is free for Docker; the new images need a few GB.`, `Free some disk space ${where} (docker image prune, docker builder prune).`);
    }
  }

  const reports = nodes.flatMap((n) => (n.live && n.updater && n.report ? [{ nodeId: n.nodeId, r: n.report }] : []));
  const targets = reports.flatMap(({ r }) => (r.target ? [r.target] : []));
  if (new Set(targets.map((t) => t.commit)).size > 1) {
    block("differ", "The nodes do not see the same newest version yet.", "Wait a few minutes: each looks again every five minutes.");
  } else if (targets[0]) {
    // Described by the node that is furthest behind: it has the most to do.
    const target = targets.reduce((a, b) => (b.commits > a.commits ? b : a));
    plan.target = { ...target, ciChecked: targets.every((t) => t.ciChecked), infraChanged: targets.some((t) => t.infraChanged) };
    // A node left half way has the commit checked out already and still needs it.
    plan.upgrade = reports.filter(({ r }) => r.head !== target.commit || r.unfinished).map(({ nodeId }) => nodeId);
  }

  plan.unfinished = reports.filter(({ r }) => r.unfinished).map(({ nodeId }) => nodeId);

  // Going back: the version the upgraded nodes ran before, only on nodes that recorded exactly that.
  const previous = reports.flatMap(({ r }) => (r.rollbackTo ? [r.rollbackTo] : []));
  if (previous.length > 0 && new Set(previous.map((p) => p.commit)).size === 1) {
    plan.rollbackTo = previous[0]!;
    // Last node first, as scripts/upgrade-cluster.sh does.
    plan.rollback = reports.filter(({ r }) => r.rollbackTo).map(({ nodeId }) => nodeId).reverse();
  }
  return plan;
}
