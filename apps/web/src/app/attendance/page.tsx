"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BarChart3 } from "lucide-react";
import type { AttendanceDashboard, AttendanceSeries } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { usePoll } from "@/lib/use-poll";
import { inputCls } from "../monitoring/network-cisco/cisco-ui";
import { fmtWhen, getJson, useAttendance } from "./attendance-ui";
import { TimelineChart } from "./timeline-chart";

const RANGES = [
  { key: "8w", label: "Last 8 weeks", days: 56 },
  { key: "6m", label: "Last 6 months", days: 183 },
  { key: "1y", label: "Last 12 months", days: 365 },
  { key: "all", label: "Everything", days: 3650 },
] as const;

interface RoomRow {
  locationId: string;
  name: string;
}

/** The module's front page: every counted event on a timeline, with the average and the best. */
export default function AttendanceDashboardPage() {
  const router = useRouter();
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("6m");
  const [room, setRoom] = useState("");
  const [series, setSeries] = useState("");
  const [data, setData] = useState<AttendanceDashboard | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const rooms = useAttendance<RoomRow[]>("/rooms");
  const seriesList = useAttendance<AttendanceSeries[]>("/series");

  const query = useMemo(() => {
    const days = RANGES.find((r) => r.key === range)!.days;
    const q = new URLSearchParams({ from: new Date(Date.now() - days * 86_400_000).toISOString() });
    if (room) q.set("location", room);
    if (series) q.set("series", series);
    return q.toString();
  }, [range, room, series]);

  // Refreshed every 30 s so a number a counter has just saved appears without a reload; stops while the tab is hidden.
  const load = useCallback(async () => {
    const r = await getJson<AttendanceDashboard>(`/dashboard?${query}`);
    if (r.ok) {
      setData(r.data);
      setFailed(null);
    } else setFailed(r.status);
  }, [query]);
  useEffect(() => {
    void load();
  }, [load]);
  usePoll(load, 30_000, { immediate: false });

  if (failed === 403) return <p className="text-sm text-slate-600 dark:text-slate-300">Your groups do not include Attendance.</p>;
  const s = data?.summary;
  return (
    <div className="space-y-6">
      <div>
        <PageTitle icon={BarChart3}>Attendance</PageTitle>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">How many people came to each event, in date order.</p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-slate-600 dark:text-slate-300">Period</span>
          <select value={range} onChange={(e) => setRange(e.target.value as typeof range)} className={inputCls}>
            {RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-slate-600 dark:text-slate-300">Room</span>
          <select value={room} onChange={(e) => setRoom(e.target.value)} className={inputCls}>
            <option value="">All rooms</option>
            {(rooms.data ?? []).map((r) => <option key={r.locationId} value={r.locationId}>{r.name}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-slate-600 dark:text-slate-300">Recurring event</span>
          <select value={series} onChange={(e) => setSeries(e.target.value)} className={inputCls}>
            <option value="">All events</option>
            {(seriesList.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
          </select>
        </label>
      </div>

      {data ? (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Events in the period" value={s!.events} />
            <Stat label="Counted" value={s!.counted} />
            <Stat label="Average attendance" value={s!.average ?? "-"} />
            <Stat label="Best" value={s!.best ? s!.best.figure : "-"} hint={s!.best ? `${s!.best.title}, ${fmtWhen(s!.best.startsAt)}` : undefined} />
          </dl>
          <section aria-label="Timeline" className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
            <TimelineChart points={data.points} onOpen={(id) => router.push(`/attendance/events/${id}`)} />
          </section>
        </>
      ) : (
        <p className="text-sm text-slate-600 dark:text-slate-300">{failed ? "The dashboard could not be read." : "Loading…"}</p>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
      <dt className="text-xs text-slate-600 dark:text-slate-300">{label}</dt>
      <dd className="mt-0.5 text-2xl font-semibold">{value}</dd>
      {hint ? <dd className="mt-0.5 truncate text-xs text-slate-600 dark:text-slate-300">{hint}</dd> : null}
    </div>
  );
}
