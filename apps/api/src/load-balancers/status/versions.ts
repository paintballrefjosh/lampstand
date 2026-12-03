import { LB_MIN_VERSION, LB_NEWEST_TESTED_VERSION } from "@lampstand/shared";

/**
 * Version strings as the nodes report them: HAProxy "3.2.25-0ubuntu0.26.04.2", the Data Plane API "v3.2.21 b1330f53".
 * Only the leading major.minor(.patch) counts; the distribution suffix and the build id are ignored.
 */
export interface LbVersion {
  major: number;
  minor: number;
  /** null when the string names only a series ("3.2"). */
  patch: number | null;
}

/** The version's numbers, or null when the text does not start with one. */
export function parseVersion(raw: string): LbVersion | null {
  const match = /^\s*v?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(raw);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: match[3] === undefined ? null : Number(match[3]) };
}

/** Compares major.minor with a series such as "3.2": negative when the version is older, 0 same series, positive newer. */
export function compareWithSeries(version: LbVersion, series: string): number {
  const target = parseVersion(series);
  if (!target) throw new Error(`Not a version series: ${series}`);
  if (version.major !== target.major) return version.major - target.major;
  return version.minor - target.minor;
}

/** Whether two reports name the same release (patch numbers compared when both have one). */
export function sameRelease(a: LbVersion, b: LbVersion): boolean {
  return a.major === b.major && a.minor === b.minor && (a.patch ?? -1) === (b.patch ?? -1);
}

export type VersionVerdict = "ok" | "too-old" | "untested" | "unreadable";

/**
 * The verdict for a node's version against the supported and tested series (docs/load-balancers.md, 3.2): older than the
 * minimum fails, newer than the newest tested series warns, anything else is fine.
 */
export function versionVerdict(raw: string, newestTested: string = LB_NEWEST_TESTED_VERSION): VersionVerdict {
  const version = parseVersion(raw);
  if (!version) return "unreadable";
  if (compareWithSeries(version, LB_MIN_VERSION) < 0) return "too-old";
  if (compareWithSeries(version, newestTested) > 0) return "untested";
  return "ok";
}
