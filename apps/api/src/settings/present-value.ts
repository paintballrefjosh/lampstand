import { findKnownSetting, LOADBALANCER_KEYS } from "@lampstand/shared";

/** Written and read only by the load balancer ACME service, never through these routes (docs/load-balancers.md, section 6). */
export const SYSTEM_ONLY_KEYS: ReadonlySet<string> = new Set([LOADBALANCER_KEYS.acmeAccountKey]);

/**
 * A secret is never returned, not even to someone who may change it: the answer says whether one is saved. Writing the
 * placeholder back keeps the saved value. A key the catalog does not know (one an older release used) may be a secret, so
 * it is treated as one.
 */
export const SECRET_PLACEHOLDER = "********";
export function presentValue(key: string, value: unknown): unknown {
  const known = findKnownSetting(key);
  if (known && known.type !== "secret" && !SYSTEM_ONLY_KEYS.has(key)) return value;
  return value === null || value === undefined || value === "" ? null : SECRET_PLACEHOLDER;
}
