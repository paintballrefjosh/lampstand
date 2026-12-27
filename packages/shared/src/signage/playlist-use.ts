import { scheduleWindows, type CompileSchedule } from "./compile";

/**
 * Where a playlist stands, for the order of the Playlists page:
 *  - `active`: a schedule entry that is on shows it now or later, or it is a screen's fallback (which plays whenever nothing else does).
 *  - `past`: schedule entries name it, but none will show it again (they are over, or switched off).
 *  - `unused`: no schedule entry names it and no screen falls back to it.
 */
export const SIGNAGE_PLAYLIST_USES = ["active", "past", "unused"] as const;
export type SignagePlaylistUse = (typeof SIGNAGE_PLAYLIST_USES)[number];

type Timed = Pick<CompileSchedule, "kind" | "startsAt" | "endsAt" | "daysOfWeek" | "monthWeeks" | "startTime" | "endTime" | "startDate" | "endDate">;

const DAY_MS = 86_400_000;
/** Every weekday of every week of the month (first to fourth, last) comes round well within this. */
const REPEATS_WITHIN_DAYS = 70;

/** Is a schedule entry on now, or will it be? Judged on its times alone, not on whether it is switched on. */
export function signageScheduleHasFuture(s: Timed, tz: string, now: Date): boolean {
  if (s.kind === "once") return !!s.startsAt && !!s.endsAt && s.endsAt > s.startsAt && s.endsAt > now;
  if (!s.startTime || !s.endTime || !s.daysOfWeek.length) return false;
  if (!s.endDate) return true;
  // The last day can hold none of its weekdays, so its windows are looked at. A day of slack each way covers the time zone
  // and an entry that runs past midnight.
  const from = Math.max(now.getTime(), s.startDate ? Date.parse(`${s.startDate}T00:00:00Z`) - DAY_MS : 0);
  const to = Math.min(Date.parse(`${s.endDate}T00:00:00Z`) + 3 * DAY_MS, from + REPEATS_WITHIN_DAYS * DAY_MS);
  return to > from && scheduleWindows(s, new Date(from), new Date(to), tz).length > 0;
}

/** Each named playlist's use; one that is not in the answer is `unused`. */
export function signagePlaylistUses(schedules: ReadonlyArray<Timed & { playlistId: string; enabled: boolean }>, fallbacks: Iterable<string>, tz: string, now: Date): Map<string, SignagePlaylistUse> {
  const uses = new Map<string, SignagePlaylistUse>();
  for (const id of fallbacks) uses.set(id, "active");
  for (const s of schedules) {
    if (uses.get(s.playlistId) === "active") continue;
    uses.set(s.playlistId, s.enabled && signageScheduleHasFuture(s, tz, now) ? "active" : "past");
  }
  return uses;
}
