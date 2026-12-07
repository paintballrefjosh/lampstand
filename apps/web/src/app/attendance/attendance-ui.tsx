"use client";

import { useCallback, useEffect, useState } from "react";

/** Read JSON from the Attendance proxy; null when it cannot be read (the caller shows its own message). */
export async function getJson<T>(path: string): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  try {
    const r = await fetch(`/api/attendance${path}`, { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) return { ok: false, status: r.status };
    return { ok: true, data: (await r.json()) as T };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** A list read once, with a reload function. `data` is null while loading and when it could not be read (`failed`). */
export function useAttendance<T>(path: string | null): { data: T | null; failed: number | null; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const reload = useCallback(async () => {
    if (path === null) return;
    const r = await getJson<T>(path);
    if (r.ok) {
      setData(r.data);
      setFailed(null);
    } else setFailed(r.status);
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, failed, reload };
}

const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const shortFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

export const fmtDate = (iso: string) => dateFmt.format(new Date(iso));
export const fmtTime = (iso: string) => timeFmt.format(new Date(iso));
export const fmtShort = (iso: string) => shortFmt.format(new Date(iso));
export const fmtWhen = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;

/** `datetime-local` value (the browser's own clock) for an instant, and back to an ISO string with offset. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => new Date(v).toISOString();

export const WEEKDAYS = [
  { n: 1, short: "Mon", full: "Monday" },
  { n: 2, short: "Tue", full: "Tuesday" },
  { n: 3, short: "Wed", full: "Wednesday" },
  { n: 4, short: "Thu", full: "Thursday" },
  { n: 5, short: "Fri", full: "Friday" },
  { n: 6, short: "Sat", full: "Saturday" },
  { n: 7, short: "Sun", full: "Sunday" },
];

export function weekdaysText(days: number[]): string {
  return days.map((d) => WEEKDAYS.find((w) => w.n === d)?.short ?? "").join(", ");
}

export const primaryBtn = "inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50";
export const quietBtn = "inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800";
export const PHASE_LABEL = { upcoming: "Upcoming", now: "On now", past: "Past" } as const;
