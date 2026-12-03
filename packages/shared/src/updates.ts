/**
 * New version detection (apps/api/src/updates/): the API reads the version file on the master branch of the GitHub
 * repository and lists the commits the running build does not have. Pure rules and the shape the admin Updates page shows.
 */

export const UPDATE_KEYS = {
  enabled: "updates.check_enabled",
  repository: "updates.repository",
  interval: "updates.check_interval",
} as const;

/** How often to check, stored as a number and a unit: "30m", "6h", "2d". */
export const UPDATE_INTERVAL_UNITS = { m: "minutes", h: "hours", d: "days" } as const;
export type UpdateIntervalUnit = keyof typeof UPDATE_INTERVAL_UNITS;
export const DEFAULT_UPDATE_INTERVAL = "6h";
/** GitHub allows few requests without a token (60 an hour), so not more often than this. */
export const MIN_UPDATE_INTERVAL_MIN = 15;
export const MAX_UPDATE_INTERVAL_MIN = 30 * 24 * 60;

const MINUTES_PER: Record<UpdateIntervalUnit, number> = { m: 1, h: 60, d: 24 * 60 };

/** The interval in minutes, or null when it cannot be read or is out of range. */
export function updateIntervalMinutes(value: unknown): number | null {
  const m = typeof value === "string" ? /^(\d{1,5})([mhd])$/.exec(value.trim()) : null;
  if (!m) return null;
  const minutes = Number(m[1]) * MINUTES_PER[m[2] as UpdateIntervalUnit];
  return minutes >= MIN_UPDATE_INTERVAL_MIN && minutes <= MAX_UPDATE_INTERVAL_MIN ? minutes : null;
}

/** "every 6 hours", "every day". */
export function describeUpdateInterval(value: string): string {
  const m = /^(\d+)([mhd])$/.exec(value);
  if (!m) return "";
  const unit = UPDATE_INTERVAL_UNITS[m[2] as UpdateIntervalUnit];
  return Number(m[1]) === 1 ? `every ${unit.slice(0, -1)}` : `every ${Number(m[1])} ${unit}`;
}

export const DEFAULT_UPDATE_REPOSITORY = "paintballrefjosh/lampstand";

/** `owner/name` on GitHub: nothing that could change the path of the addresses built from it. */
export function isRepositoryName(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(value);
}

/** The numbers of "v1.4", or null for anything else. */
export function parseAppVersion(value: string): [number, number] | null {
  const m = /^v(\d{1,6})\.(\d{1,6})$/.exec(value.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Negative when `a` is older than `b`, 0 when equal or when either cannot be read, positive when newer. */
export function compareAppVersions(a: string, b: string): number {
  const x = parseAppVersion(a);
  const y = parseAppVersion(b);
  if (!x || !y) return 0;
  return x[0] !== y[0] ? x[0] - y[0] : x[1] - y[1];
}

export interface UpdateCommit {
  sha: string;
  /** The first line of the commit message. */
  title: string;
  /** The rest of it, without attribution trailers. */
  body: string;
  date: string;
}

/** What the last check found, kept in `job_state` so every node shows the same. */
export interface UpdateCheck {
  checkedAt: string;
  repository: string;
  /** The version on master; null when the check failed. */
  latestVersion: string | null;
  /** The build the changes are counted from; null when it is not a commit GitHub knows. */
  baseBuild: string | null;
  /** Newest first. */
  commits: UpdateCommit[];
  /** How many commits master is ahead; more than `commits.length` when the list was cut. */
  totalCommits: number;
  /** The list is simply the latest commits on master and may include changes already installed. */
  approximate: boolean;
  error: string | null;
}

export interface UpdateStatus {
  enabled: boolean;
  repository: string;
  /** How often it is checked, as stored ("6h"). */
  interval: string;
  /** The version the node that answered runs. */
  runningVersion: string;
  runningBuild: string | null;
  available: boolean;
  check: UpdateCheck | null;
}
