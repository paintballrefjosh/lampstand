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
  checkedAt: string;
  /** The checkout's `origin`, as configured. */
  origin: string;
  head: string;
  /** The first changed file of a checkout with local changes. */
  dirty: string | null;
  freeMb: number | null;
  rollbackTo: { commit: string; version: string | null } | null;
  target: UpgradeTarget | null;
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
  steps: Array<{ nodeId: string; state: UpgradeStepState; phase: string | null; log: string }>;
}

export interface UpgradeStatus {
  agent: UpgradeAgentReport | null;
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
