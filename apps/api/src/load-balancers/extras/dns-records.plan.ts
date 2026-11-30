import { isIP } from "node:net";

export type RecordType = "A" | "AAAA" | "CNAME";

export interface WantedRecord {
  type: RecordType;
  value: string;
}

export interface ExistingRecord {
  type: string;
  value: string;
}

/** A host name (no wildcard) for a CNAME target. */
const TARGET_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;

/**
 * What record an address or host name needs: an IPv4 address is an A, an IPv6 address an AAAA, a host name a CNAME. Null for
 * anything else. `allowName` is false for the internal record, which points at the virtual IP.
 */
export function recordFor(value: string, options: { allowName: boolean }): WantedRecord | null {
  const v = value.trim().replace(/\.$/, "").toLowerCase();
  if (v === "") return null;
  const family = isIP(v);
  if (family === 4) return { type: "A", value: v };
  if (family === 6) return { type: "AAAA", value: v };
  if (options.allowName && TARGET_NAME.test(v)) return { type: "CNAME", value: v };
  return null;
}

function same(a: string, b: string): boolean {
  return a.trim().replace(/\.$/, "").toLowerCase() === b.trim().replace(/\.$/, "").toLowerCase();
}

/**
 * What to do with a name that already has records. Records of the wanted type with the wanted value: nothing to do
 * ("exists"). Records that would conflict (the same type with another value, or a CNAME, which excludes every other
 * record of the name): reported as "exists" with their values unless the caller allowed a replacement, in which case
 * exactly those conflicting records are removed first. Other records of the name (a TXT, say) are never touched.
 */
export type RecordPlan =
  | { kind: "create" }
  | { kind: "exists"; existing: string }
  | { kind: "replace"; remove: ExistingRecord[] };

export function planRecord(existing: ExistingRecord[], want: WantedRecord, replaceExisting: boolean): RecordPlan {
  const sameType = existing.filter((e) => e.type === want.type);
  if (sameType.some((e) => same(e.value, want.value))) {
    return { kind: "exists", existing: sameType.map((e) => e.value).join(", ") };
  }
  const conflicting = existing.filter((e) => e.type === want.type || e.type === "CNAME" || want.type === "CNAME");
  if (conflicting.length === 0) return { kind: "create" };
  if (!replaceExisting) return { kind: "exists", existing: conflicting.map((e) => e.value).join(", ") };
  return { kind: "replace", remove: conflicting };
}
