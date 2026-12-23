"use client";

import { useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { formatMonitorSchedule, parseMonitorSchedule, scheduleClock, scheduleMinutes, type ScheduleWindow } from "@lampstand/shared";

/**
 * Weekly windows picked with day buttons and time inputs, kept as the schedule text monitors and livestreams already use
 * (`Sun,Wed 10:15-12:15; Fri 19:00-21:00`, on the site's clock). Text that cannot be read shows as it is until it is fixed
 * or replaced. A window may end earlier than it starts: it then runs into the next morning.
 */

const DAYS = [
  { n: 1, short: "Mon", full: "Monday" },
  { n: 2, short: "Tue", full: "Tuesday" },
  { n: 3, short: "Wed", full: "Wednesday" },
  { n: 4, short: "Thu", full: "Thursday" },
  { n: 5, short: "Fri", full: "Friday" },
  { n: 6, short: "Sat", full: "Saturday" },
  { n: 7, short: "Sun", full: "Sunday" },
];

interface Row {
  key: number;
  days: number[];
  start: string;
  end: string;
}

function toRows(text: string, nextKey: () => number): Row[] | null {
  try {
    return parseMonitorSchedule(text).map((w) => ({ key: nextKey(), days: w.days, start: scheduleClock(w.start), end: scheduleClock(w.end) }));
  } catch {
    return null;
  }
}

function toText(rows: Row[]): string {
  const windows: ScheduleWindow[] = [];
  for (const r of rows) {
    const start = scheduleMinutes(r.start);
    const end = scheduleMinutes(r.end);
    if (start === null || end === null || start === end || r.days.length === 0) continue;
    windows.push({ days: r.days, start, end });
  }
  return formatMonitorSchedule(windows);
}

export function SchedulePicker({ value, onChange, legend = "When it should be live" }: { value: string; onChange: (text: string) => void; legend?: string }) {
  const keys = useRef(0);
  const nextKey = () => ++keys.current;
  const [rows, setRows] = useState<Row[] | null>(() => toRows(value, nextKey));
  const idBase = useId();
  const [rawText, setRawText] = useState(value);

  if (rows === null) {
    return (
      <fieldset className="space-y-2">
        <legend className="text-xs text-slate-600 dark:text-slate-300">{legend}</legend>
        <p className="text-xs text-amber-800 dark:text-amber-300">This schedule is in a form the picker cannot read. Fix it here, or clear it to pick days and times.</p>
        <input
          aria-label="Schedule text"
          value={rawText}
          onChange={(e) => {
            setRawText(e.target.value);
            onChange(e.target.value);
            const parsed = toRows(e.target.value, nextKey);
            if (parsed) setRows(parsed);
          }}
          className="block w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
        />
      </fieldset>
    );
  }

  const set = (next: Row[]) => {
    setRows(next);
    onChange(toText(next));
  };
  const patch = (key: number, p: Partial<Row>) => set(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));

  return (
    <fieldset className="space-y-2">
      <legend className="text-xs text-slate-600 dark:text-slate-300">{legend}</legend>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">No times set: it is checked all the time and never counted as &ldquo;should be live&rdquo;.</p>
      ) : null}
      <ul className="space-y-2">
        {rows.map((r, i) => {
          const start = scheduleMinutes(r.start);
          const end = scheduleMinutes(r.end);
          const problem =
            r.days.length === 0 ? "Pick at least one day." : start === null || end === null ? "Set both times." : start === end ? "It starts and ends at the same time." : null;
          return (
            <li key={r.key} className="rounded-md border border-slate-300 p-2 dark:border-slate-700">
              <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                <div role="group" aria-label={`Days, time ${i + 1}`} className="flex flex-wrap gap-1">
                  {DAYS.map((d) => {
                    const on = r.days.includes(d.n);
                    return (
                      <button
                        key={d.n}
                        type="button"
                        aria-pressed={on}
                        title={d.full}
                        onClick={() => patch(r.key, { days: on ? r.days.filter((x) => x !== d.n) : [...r.days, d.n].sort() })}
                        className={`min-h-[28px] min-w-[44px] rounded-sm px-2 py-1 text-xs font-medium ${on ? "bg-brand-600 text-white" : "border border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"}`}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                </div>
                <label className="block text-xs text-slate-600 dark:text-slate-300" htmlFor={`${idBase}-s${r.key}`}>
                  Starts
                  <input id={`${idBase}-s${r.key}`} type="time" value={r.start} onChange={(e) => patch(r.key, { start: e.target.value })} className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
                </label>
                <label className="block text-xs text-slate-600 dark:text-slate-300" htmlFor={`${idBase}-e${r.key}`}>
                  Ends
                  <input id={`${idBase}-e${r.key}`} type="time" value={r.end} onChange={(e) => patch(r.key, { end: e.target.value })} className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-950" />
                </label>
                <button type="button" onClick={() => set(rows.filter((x) => x.key !== r.key))} aria-label={`Remove time ${i + 1}`} className="mb-0.5 rounded-sm p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
              {problem ? <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">{problem} It is left out until fixed.</p> : null}
              {!problem && start !== null && end !== null && end < start ? <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Ends the next morning.</p> : null}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={() => set([...rows, { key: nextKey(), days: [7], start: "10:00", end: "12:00" }])}
        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden /> {rows.length === 0 ? "Add the days and times" : "Add another time"}
      </button>
      <p className="text-xs text-slate-500 dark:text-slate-400">On the site&apos;s clock.</p>
    </fieldset>
  );
}
