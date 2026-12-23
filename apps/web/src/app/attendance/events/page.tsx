"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { CalendarDays, Camera, Pencil, Plus, Repeat, Trash2 } from "lucide-react";
import { PERMISSIONS, type AttendanceEvent, type AttendanceSeries } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, sendJson, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { fmtWhen, PHASE_LABEL, primaryBtn, quietBtn, weekdaysText, useAttendance } from "../attendance-ui";
import { EventFormModal, SeriesFormModal } from "./event-forms";

/** Events: what is on now, what is coming and what just happened. A counter opens one to type numbers into its boxes. */
export default function EventsPage() {
  const me = useViewer();
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const events = useAttendance<AttendanceEvent[]>("/events");
  const series = useAttendance<AttendanceSeries[]>("/series");
  const [editEvent, setEditEvent] = useState<AttendanceEvent | "new" | null>(null);
  const [editSeries, setEditSeries] = useState<AttendanceSeries | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = events.reload;
  const reloadSeries = series.reload;
  usePoll(useCallback(() => void reload(), [reload]), 20_000, { immediate: false });

  async function removeEvent(e: AttendanceEvent) {
    if (!window.confirm(`Delete "${e.title}" (${fmtWhen(e.startsAt)}) and every number counted for it?`)) return;
    try {
      await sendJson(`/api/attendance/events/${e.id}`, "DELETE");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function removeSeries(s: AttendanceSeries) {
    if (!window.confirm(`Stop "${s.title}" repeating? Events already counted stay; empty future ones are removed.`)) return;
    try {
      await sendJson(`/api/attendance/series/${s.id}`, "DELETE");
      await Promise.all([reload(), reloadSeries()]);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const list = events.data ?? [];
  const now = list.filter((e) => e.phase === "now");
  const upcoming = list.filter((e) => e.phase === "upcoming");
  const past = list.filter((e) => e.phase === "past").reverse();

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={CalendarDays}>Events</PageTitle>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Open an event to enter its numbers. Recurring events are made four weeks ahead.</p>
        </div>
        {admin ? (
          <div className="flex gap-2">
            <button onClick={() => setEditSeries("new")} className={quietBtn}><Repeat className="h-4 w-4" aria-hidden /> Recurring event</button>
            <button onClick={() => setEditEvent("new")} className={primaryBtn}><Plus className="h-4 w-4" aria-hidden /> Add an event</button>
          </div>
        ) : null}
      </div>
      {error ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</p> : null}

      {events.data === null ? <p className="text-sm text-slate-600 dark:text-slate-300">{events.failed ? "Events could not be read." : "Loading…"}</p> : null}
      <Section title="On now" events={now} admin={admin} onEdit={setEditEvent} onDelete={removeEvent} />
      <Section title="Coming up" events={upcoming} admin={admin} onEdit={setEditEvent} onDelete={removeEvent} empty="Nothing is planned for the next four weeks." show={events.data !== null} />
      <Section title="Recent" events={past} admin={admin} onEdit={setEditEvent} onDelete={removeEvent} />

      <section aria-labelledby="series-h">
        <h2 id="series-h" className="mb-2 text-lg font-semibold">Recurring events</h2>
        {(series.data ?? []).length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">None yet.{admin ? " Add one so counters can simply pick the Sunday instance." : ""}</p>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-md border border-slate-300 dark:divide-slate-800 dark:border-slate-800">
            {series.data!.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div>
                  <span className="font-medium">{s.title}</span>{" "}
                  {!s.enabled ? <span className="rounded-sm bg-slate-200 px-1.5 py-0.5 text-xs dark:bg-slate-700">paused</span> : null}
                  <div className="text-slate-600 dark:text-slate-300">
                    {weekdaysText(s.weekdays)} at {s.startTime}, {s.durationMin} min{s.locationName ? `, ${s.locationName}` : ""}
                    {s.useCameras ? ", cameras on" : ""}
                  </div>
                </div>
                {admin ? (
                  <div className="flex gap-1">
                    <button onClick={() => setEditSeries(s)} className={quietBtn} aria-label={`Edit ${s.title}`}><Pencil className="h-4 w-4" aria-hidden /></button>
                    <button onClick={() => void removeSeries(s)} className={quietBtn} aria-label={`Delete ${s.title}`}><Trash2 className="h-4 w-4" aria-hidden /></button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {editEvent ? <EventFormModal event={editEvent === "new" ? null : editEvent} onClose={() => setEditEvent(null)} onSaved={() => { setEditEvent(null); void reload(); }} /> : null}
      {editSeries ? <SeriesFormModal series={editSeries === "new" ? null : editSeries} onClose={() => setEditSeries(null)} onSaved={() => { setEditSeries(null); void Promise.all([reload(), reloadSeries()]); }} /> : null}
    </div>
  );
}

function Section({ title, events, admin, onEdit, onDelete, empty, show = true }: { title: string; events: AttendanceEvent[]; admin: boolean; onEdit: (e: AttendanceEvent) => void; onDelete: (e: AttendanceEvent) => void; empty?: string; show?: boolean }) {
  if (events.length === 0 && !(empty && show)) return null;
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      {events.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">{empty}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((e) => (
            <li key={e.id} className={`rounded-md border p-3 ${e.phase === "now" ? "border-brand-500 bg-brand-50 dark:bg-brand-950/30" : "border-slate-300 dark:border-slate-800"}`}>
              <div className="flex items-start justify-between gap-2">
                <Link href={`/attendance/events/${e.id}`} className="font-medium text-brand-700 hover:underline dark:text-brand-300">{e.title}</Link>
                <span className="shrink-0 rounded-sm bg-slate-200 px-1.5 py-0.5 text-xs dark:bg-slate-700">{e.closed ? "Closed" : PHASE_LABEL[e.phase]}</span>
              </div>
              <div className="mt-1 text-sm text-slate-600 dark:text-slate-300">{fmtWhen(e.startsAt)}</div>
              <div className="text-sm text-slate-600 dark:text-slate-300">{e.locationName ?? "No room"}{e.useCameras ? <Camera className="ml-1.5 inline h-3.5 w-3.5" aria-label="Counted by camera too" /> : null}</div>
              <div className="mt-2 flex items-end justify-between">
                <div>
                  {e.counts.figure !== null ? (
                    <span className="text-2xl font-semibold">{e.counts.figure}<span className="ml-1 text-xs font-normal text-slate-600 dark:text-slate-300">{e.counts.figureSource === "camera" ? "by camera" : "people"}</span></span>
                  ) : (
                    <span className="text-sm text-slate-600 dark:text-slate-300">{e.phase === "upcoming" ? "Not started" : "Not counted"}</span>
                  )}
                  {e.boxesTotal > 0 && e.phase !== "upcoming" ? <div className="text-xs text-slate-600 dark:text-slate-300">{e.boxesCounted} of {e.boxesTotal} boxes</div> : null}
                </div>
                {admin ? (
                  <div className="flex gap-1">
                    <button onClick={() => onEdit(e)} className={quietBtn} aria-label={`Edit ${e.title}`}><Pencil className="h-4 w-4" aria-hidden /></button>
                    <button onClick={() => onDelete(e)} className={quietBtn} aria-label={`Delete ${e.title}`}><Trash2 className="h-4 w-4" aria-hidden /></button>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
