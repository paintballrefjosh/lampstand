import { HOST_DOWN_RULE_ID } from "@lampstand/shared";

/** How long every poll of a host must fail before anyone is told: a restart or one lost connection is not an outage. */
export const HOST_DOWN_AFTER_MS = 3 * 60_000;

export interface AlertEntry {
  breachingSince: string | null; // ISO
  open: boolean;
  incidentId: string | null;
}

export type AlertStateMap = Record<string, AlertEntry>;

/**
 * What one poll means for "the host does not answer". Kept in the host's `alert_state` beside its threshold rules, so it
 * survives a restart and a poll on another node. `restart` is a poll with nothing before it (new, or monitoring was just
 * switched back on): an older failure then says nothing about how long the host has been away.
 */
export function stepHostReachability(
  prev: AlertEntry | undefined,
  poll: { ok: boolean; restart: boolean },
  now: Date,
): { entry: AlertEntry | null; action: "open" | "resolve" | null } {
  if (poll.ok) return { entry: null, action: prev?.open ? "resolve" : null };
  if (prev?.open) return { entry: prev, action: null };
  const since = !poll.restart && prev?.breachingSince ? prev.breachingSince : now.toISOString();
  const due = now.getTime() - new Date(since).getTime() >= HOST_DOWN_AFTER_MS;
  return { entry: { breachingSince: since, open: false, incidentId: null }, action: due ? "open" : null };
}

/** The state map with this rule's entry replaced (or removed). */
export function withHostEntry(state: AlertStateMap, entry: AlertEntry | null): AlertStateMap {
  const { [HOST_DOWN_RULE_ID]: _old, ...rest } = state;
  return entry ? { ...rest, [HOST_DOWN_RULE_ID]: entry } : rest;
}
