"use client";

import { useId, useMemo, useState } from "react";
import type { AttendanceDashboardPoint } from "@lampstand/shared";
import { fmtShort, fmtWhen } from "./attendance-ui";

const W = 960;
const H = 320;
const M = { top: 16, right: 20, bottom: 44, left: 52 };

/** A "nice" top for the y axis and its ticks. */
function niceScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 10, ticks: [0, 5, 10] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/**
 * Attendance over time: one dot per counted event on a time axis, joined by a line in date order. A solid dot is a number a
 * person counted; a ring is the camera's peak (nobody counted). Every dot is focusable with its details in a label, and the
 * same numbers are in a table under the chart.
 */
export function TimelineChart({ points, onOpen }: { points: AttendanceDashboardPoint[]; onOpen?: (eventId: string) => void }) {
  const titleId = useId();
  const [hover, setHover] = useState<string | null>(null);
  const counted = useMemo(() => points.filter((p) => p.figure !== null).sort((a, b) => a.startsAt.localeCompare(b.startsAt)), [points]);

  const geometry = useMemo(() => {
    if (counted.length === 0) return null;
    const t0 = Date.parse(counted[0]!.startsAt);
    const t1 = Date.parse(counted[counted.length - 1]!.startsAt);
    const span = Math.max(t1 - t0, 1);
    const { top, ticks } = niceScale(Math.max(...counted.map((p) => p.figure!)));
    const x = (iso: string) => (counted.length === 1 ? M.left + (W - M.left - M.right) / 2 : M.left + ((Date.parse(iso) - t0) / span) * (W - M.left - M.right));
    const y = (v: number) => H - M.bottom - (v / top) * (H - M.top - M.bottom);
    // About six dates along the bottom, taken from the events themselves so each label sits under a real dot.
    const every = Math.max(1, Math.ceil(counted.length / 6));
    const labeled = counted.filter((_, i) => i % every === 0 || i === counted.length - 1);
    return { ticks, x, y, labeled };
  }, [counted]);

  if (!geometry) return <p className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">No counted events in this period yet.</p>;
  const { ticks, x, y, labeled } = geometry;
  const line = counted.map((p) => `${x(p.startsAt)},${y(p.figure!)}`).join(" ");
  const active = counted.find((p) => p.eventId === hover) ?? null;

  return (
    <div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-labelledby={titleId} className="h-auto w-full text-slate-700 dark:text-slate-300">
          <title id={titleId}>{`Attendance of ${counted.length} events, from ${fmtShort(counted[0]!.startsAt)} to ${fmtShort(counted[counted.length - 1]!.startsAt)}`}</title>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={t === 0 ? 0.5 : 0.15} />
              <text x={M.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={12} fill="currentColor">{t}</text>
            </g>
          ))}
          {labeled.map((p) => (
            <text key={p.eventId} x={x(p.startsAt)} y={H - M.bottom + 20} textAnchor="middle" fontSize={12} fill="currentColor">{fmtShort(p.startsAt)}</text>
          ))}
          {counted.length > 1 ? <polyline points={line} fill="none" stroke="#2563eb" strokeWidth={2} strokeOpacity={0.55} strokeLinejoin="round" /> : null}
          {counted.map((p) => {
            const manual = p.manual !== null;
            return (
              <circle
                key={p.eventId}
                cx={x(p.startsAt)}
                cy={y(p.figure!)}
                r={hover === p.eventId ? 8 : 6}
                fill={manual ? "#2563eb" : "#ffffff"}
                stroke={manual ? "#1e3a8a" : "#d97706"}
                strokeWidth={manual ? 1.5 : 3}
                tabIndex={0}
                role="button"
                aria-label={`${p.title}, ${fmtWhen(p.startsAt)}: ${p.figure} people${manual ? "" : " by camera"}`}
                onMouseEnter={() => setHover(p.eventId)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(p.eventId)}
                onBlur={() => setHover(null)}
                onClick={() => onOpen?.(p.eventId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen?.(p.eventId);
                  }
                }}
                style={{ cursor: onOpen ? "pointer" : "default", outline: "none" }}
                className="focus-visible:[stroke-width:4]"
              />
            );
          })}
        </svg>
        {active ? (
          <div role="status" className="pointer-events-none absolute left-1/2 top-1 -translate-x-1/2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs shadow dark:border-slate-700 dark:bg-slate-900">
            <strong>{active.title}</strong> · {fmtWhen(active.startsAt)} · <strong>{active.figure}</strong> people{active.manual === null ? " (camera)" : ""}
            {active.locationName ? ` · ${active.locationName}` : ""}
          </div>
        ) : null}
      </div>
      <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600 dark:text-slate-300">
        <span><span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-blue-600" />Counted by a person</span>
        <span><span aria-hidden className="mr-1 inline-block h-2.5 w-2.5 rounded-full border-2 border-amber-600 bg-white" />Camera peak (nobody counted)</span>
      </p>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-slate-700 dark:text-slate-300">Show the numbers as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-300 dark:border-slate-700"><th className="py-1 pr-3">When</th><th className="pr-3">Event</th><th className="pr-3">Room</th><th className="pr-3 text-right">People</th><th className="text-right">Camera peak</th></tr>
            </thead>
            <tbody>
              {[...counted].reverse().map((p) => (
                <tr key={p.eventId} className="border-b border-slate-200 dark:border-slate-800">
                  <td className="py-1 pr-3">{fmtWhen(p.startsAt)}</td>
                  <td className="pr-3">{p.title}</td>
                  <td className="pr-3">{p.locationName ?? ""}</td>
                  <td className="pr-3 text-right font-medium">{p.figure}</td>
                  <td className="text-right">{p.cameraPeak ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
