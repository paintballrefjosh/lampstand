import { LB_NEWEST_TESTED_API_VERSION, LB_NEWEST_TESTED_VERSION, LB_MIN_VERSION, type LbCheckResult, type LbCheckStatus } from "@lampstand/shared";
import { parseVersion, sameRelease, versionVerdict } from "./versions";

/** The worst of several results: fail over warn over ok. */
export function worstStatus(results: readonly LbCheckResult[]): LbCheckStatus {
  if (results.some((r) => r.status === "fail")) return "fail";
  if (results.some((r) => r.status === "warn")) return "warn";
  return "ok";
}

/** HAProxy's version against the supported and tested series (docs/load-balancers.md, 3.2). */
export function haproxyVersionResult(raw: string): LbCheckResult {
  switch (versionVerdict(raw)) {
    case "ok":
      return { key: "haproxy_version", status: "ok", message: `HAProxy ${raw}` };
    case "too-old":
      return { key: "haproxy_version", status: "fail", message: `HAProxy ${LB_MIN_VERSION} or newer is required; this node runs ${raw}.` };
    case "untested":
      return {
        key: "haproxy_version",
        status: "warn",
        message: `HAProxy ${raw} is newer than the newest series tested (${LB_NEWEST_TESTED_VERSION}). It may work; it is not tested.`,
      };
    case "unreadable":
      return { key: "haproxy_version", status: "fail", message: `The HAProxy version "${raw}" could not be read.` };
  }
}

/** The Data Plane API's version against the same rules. */
export function apiVersionResult(raw: string): LbCheckResult {
  switch (versionVerdict(raw, LB_NEWEST_TESTED_API_VERSION)) {
    case "ok":
      return { key: "api_version", status: "ok", message: `Data Plane API ${raw}` };
    case "too-old":
      return {
        key: "api_version",
        status: "fail",
        message: `The HAProxy Data Plane API ${LB_MIN_VERSION} or newer is required; this node runs ${raw}.`,
      };
    case "untested":
      return {
        key: "api_version",
        status: "warn",
        message: `Data Plane API ${raw} is newer than the newest series tested (${LB_NEWEST_TESTED_API_VERSION}). It may work; it is not tested.`,
      };
    case "unreadable":
      return { key: "api_version", status: "fail", message: `The Data Plane API version "${raw}" could not be read.` };
  }
}

/**
 * Warns when a node's HAProxy or Data Plane API release differs from another node's in the same cluster. `others` are the
 * versions their last checks recorded; nothing is contacted.
 */
export function clusterVersionResult(
  self: { haproxy: string | null; api: string | null },
  others: { name: string; haproxy: string | null; api: string | null }[],
): LbCheckResult {
  const compared = others.filter((o) => o.haproxy !== null || o.api !== null);
  if (compared.length === 0) {
    return { key: "cluster_versions", status: "ok", message: "No other node in the cluster has been checked yet." };
  }
  const differing = compared.filter((o) => !sameVersionText(o.haproxy, self.haproxy) || !sameVersionText(o.api, self.api));
  if (differing.length === 0) {
    return { key: "cluster_versions", status: "ok", message: "Every checked node in the cluster runs the same versions." };
  }
  const detail = differing
    .map((o) => `${o.name} runs HAProxy ${o.haproxy ?? "unknown"} and Data Plane API ${o.api ?? "unknown"}`)
    .join("; ");
  return { key: "cluster_versions", status: "warn", message: `Nodes in this cluster run different versions: ${detail}.` };
}

/** Same release, judged on the numbers (the distribution suffix and build id do not count). */
function sameVersionText(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return a === b;
  return sameRelease(pa, pb);
}
