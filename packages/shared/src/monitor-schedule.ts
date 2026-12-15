import { zonedParts } from "./dashboard/zoned";

/**
 * When a monitor is checked at all: `options.schedule`, a list of weekly windows on the SITE's clock, for equipment that is
 * only meant to be on during services (a livestream, a projector, a recorder). Outside every window the probe worker does
 * not probe and records a healthy "outside its hours" check instead, so an incident left open at the end of a service
 * closes and nobody is paged at 3am on a Tuesday because the stream is off. No schedule = always checked.
 *
 * Format: windows separated by ";" or new lines, each `<days> <HH:MM>-<HH:MM>`, days as `Sun`, `Sun,Wed` or `Mon-Fri`
 * (three-letter English names). A window may cross midnight (`Sat 22:00-02:00` runs into Sunday). Unit-tested in
 * apps/api/test/monitor-schedule.test.ts; parsed the same way in the API (to refuse a bad one) and in the worker.
 */

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export interface ScheduleWindow {
  /** ISO weekdays, 1 = Monday .. 7 = Sunday. */
  days: number[];
  start: number; // minutes after midnight
  end: number; // minutes after midnight; < start = crosses midnight
}

function dayIndex(name: string): number {
  const i = DAYS.findIndex((d) => d.toLowerCase() === name.trim().slice(0, 3).toLowerCase());
  if (i < 0) throw new Error(`"${name.trim()}" is not a day (use Mon, Tue, Wed, Thu, Fri, Sat, Sun)`);
  return i + 1;
}

function clock(s: string): number {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s.trim());
  if (!m) throw new Error(`"${s.trim()}" is not a time (use HH:MM, 24-hour)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Parse a schedule; throws with a message for a person when it cannot be read. Empty text = no windows. */
export function parseMonitorSchedule(text: string): ScheduleWindow[] {
  const out: ScheduleWindow[] = [];
  for (const raw of text.split(/[;\n]/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\S+)\s+([^\s-]+)\s*-\s*(\S+)$/.exec(part);
    if (!m) throw new Error(`"${part}" should look like "Sun 08:00-13:00"`);
    const days = new Set<number>();
    for (const d of m[1]!.split(",")) {
      const range = d.split("-");
      if (range.length === 2) {
        let a = dayIndex(range[0]!);
        const b = dayIndex(range[1]!);
        for (let guard = 0; guard < 7; guard++) {
          days.add(a);
          if (a === b) break;
          a = (a % 7) + 1;
        }
      } else {
        days.add(dayIndex(d));
      }
    }
    const start = clock(m[2]!);
    const end = clock(m[3]!);
    if (start === end) throw new Error(`"${part}" starts and ends at the same time`);
    out.push({ days: [...days].sort(), start, end });
  }
  return out;
}

/** The problem with a schedule for the API to report, or null when it reads (or is empty). */
export function monitorScheduleProblem(text: unknown): string | null {
  if (text === undefined || text === null || text === "") return null;
  if (typeof text !== "string") return "The schedule must be text.";
  if (text.length > 500) return "The schedule is too long.";
  try {
    parseMonitorSchedule(text);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * How many minutes ago the window `now` is in began, on the clock of `tz`; null when `now` is in no window (or there are
 * none). With overlapping windows, the one that began most recently counts. Livestreams use it for their grace period.
 */
export function monitorScheduleMinutesIn(windows: ScheduleWindow[], now: Date, tz: string): number | null {
  const p = zonedParts(now, tz);
  const minute = p.hour * 60 + p.minute;
  const yesterday = p.weekday === 1 ? 7 : p.weekday - 1;
  let best: number | null = null;
  const keep = (m: number) => {
    if (best === null || m < best) best = m;
  };
  for (const w of windows) {
    if (w.start < w.end) {
      if (w.days.includes(p.weekday) && minute >= w.start && minute < w.end) keep(minute - w.start);
    } else {
      if (w.days.includes(p.weekday) && minute >= w.start) keep(minute - w.start);
      if (w.days.includes(yesterday) && minute < w.end) keep(24 * 60 - w.start + minute);
    }
  }
  return best;
}

/** Whether `now` falls in one of the windows, on the clock of `tz`. No windows = always. */
export function monitorScheduleActive(windows: ScheduleWindow[], now: Date, tz: string): boolean {
  if (windows.length === 0) return true;
  const p = zonedParts(now, tz);
  const minute = p.hour * 60 + p.minute;
  const yesterday = p.weekday === 1 ? 7 : p.weekday - 1;
  return windows.some((w) => {
    if (w.start < w.end) return w.days.includes(p.weekday) && minute >= w.start && minute < w.end;
    // Crosses midnight: the evening part on the day named, the morning part on the day after.
    return (w.days.includes(p.weekday) && minute >= w.start) || (w.days.includes(yesterday) && minute < w.end);
  });
}

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 540 -> "09:00". */
export function scheduleClock(minutes: number): string {
  return `${pad2(Math.floor(minutes / 60) % 24)}:${pad2(minutes % 60)}`;
}

/** "10:15" -> 615, or null when it is not a time of day (what a time input gives, and what the schedule text holds). */
export function scheduleMinutes(text: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** ISO weekdays as the text's day list: `Sun`, `Sun,Wed`, `Mon-Fri` (three or more in a row become a range). */
function dayList(days: number[]): string {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    const a = DAYS[sorted[i]! - 1]!;
    const b = DAYS[sorted[j]! - 1]!;
    if (j - i >= 2) parts.push(`${a}-${b}`);
    else for (let k = i; k <= j; k++) parts.push(DAYS[sorted[k]! - 1]!);
    i = j + 1;
  }
  return parts.join(",");
}

/** The schedule text for windows (the inverse of `parseMonitorSchedule`); a window with no day is left out. */
export function formatMonitorSchedule(windows: ScheduleWindow[]): string {
  return windows
    .filter((w) => w.days.length > 0)
    .map((w) => `${dayList(w.days)} ${scheduleClock(w.start)}-${scheduleClock(w.end)}`)
    .join("; ");
}

/** A schedule said for a person: "Sundays 10:15 to 12:15; Mon, Wed 19:00 to 20:30". Text that cannot be read comes back as it is. */
export function describeMonitorSchedule(text: string): string {
  let windows: ScheduleWindow[];
  try {
    windows = parseMonitorSchedule(text);
  } catch {
    return text;
  }
  if (windows.length === 0) return "";
  return windows
    .map((w) => {
      const days =
        w.days.length === 7 ? "Every day" : w.days.length === 1 ? `${DAY_NAMES[w.days[0]! - 1]}s` : w.days.map((d) => DAY_NAMES[d - 1]!.slice(0, 3)).join(", ");
      return `${days} ${scheduleClock(w.start)} to ${scheduleClock(w.end)}${w.end < w.start ? " (next day)" : ""}`;
    })
    .join("; ");
}

/**
 * When the next window of a schedule starts, on the clock of `tz`, for a person: `{ now: true }` while one is on, else the day and
 * time ("Tue 02:00", with "today" or "tomorrow" folded in by the caller if wanted). Null when the schedule has no window.
 */
export function nextScheduleStart(windows: ScheduleWindow[], now: Date, tz: string): { now: true } | { now: false; weekday: number; day: string; time: string; minutesAway: number } | null {
  if (windows.length === 0) return null;
  if (monitorScheduleActive(windows, now, tz)) return { now: true };
  const p = zonedParts(now, tz);
  const minute = p.hour * 60 + p.minute;
  let best: { away: number; weekday: number; start: number } | null = null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const weekday = ((p.weekday - 1 + ahead) % 7) + 1;
    for (const w of windows) {
      if (!w.days.includes(weekday)) continue;
      const away = ahead * 1440 + w.start - minute;
      if (away > 0 && (!best || away < best.away)) best = { away, weekday, start: w.start };
    }
  }
  if (!best) return null;
  return { now: false, weekday: best.weekday, day: DAYS[best.weekday - 1]!, time: scheduleClock(best.start), minutesAway: best.away };
}
