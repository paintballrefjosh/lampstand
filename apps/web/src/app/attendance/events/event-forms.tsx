"use client";

import { useId, useState } from "react";
import type { AttendanceEvent, AttendanceSeries } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal, inputCls } from "../../monitoring/network-cisco/cisco-ui";
import { WEEKDAYS, fromLocalInput, primaryBtn, quietBtn, toLocalInput, useAttendance } from "../attendance-ui";

interface RoomRow {
  locationId: string;
  name: string;
  building: string;
}

function RoomSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const rooms = useAttendance<RoomRow[]>("/rooms");
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} w-full`}>
      <option value="">No room (a total only)</option>
      {(rooms.data ?? []).map((r) => (
        <option key={r.locationId} value={r.locationId}>{r.building ? `${r.name} (${r.building})` : r.name}</option>
      ))}
    </select>
  );
}

const DURATIONS = [30, 45, 60, 75, 90, 120, 150, 180, 240];

export function EventFormModal({ event, onClose, onSaved }: { event: AttendanceEvent | null; onClose: () => void; onSaved: () => void }) {
  const ids = { title: useId(), room: useId(), at: useId(), dur: useId(), notes: useId() };
  const minutes = event ? Math.round((Date.parse(event.endsAt) - Date.parse(event.startsAt)) / 60_000) : 90;
  const [title, setTitle] = useState(event?.title ?? "");
  const [room, setRoom] = useState(event?.locationId ?? "");
  const [at, setAt] = useState(event ? toLocalInput(event.startsAt) : toLocalInput(new Date(Math.ceil(Date.now() / 900_000) * 900_000).toISOString()));
  const [dur, setDur] = useState(minutes);
  const [notes, setNotes] = useState(event?.notes ?? "");
  const [cams, setCams] = useState(event?.useCameras ?? false);
  const [closed, setClosed] = useState(event?.closed ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { title, locationId: room || null, startsAt: fromLocalInput(at), durationMin: dur, notes, useCameras: cams };
      if (event) await sendJson(`/api/attendance/events/${event.id}`, "PATCH", { ...body, closed });
      else await sendJson("/api/attendance/events", "POST", body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={event ? "Edit event" : "Add an event"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label htmlFor={ids.title} className="mb-1 block text-sm">What is it?</label>
          <input id={ids.title} required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={`${inputCls} w-full`} placeholder="Sunday morning service" />
        </div>
        <div>
          <label htmlFor={ids.room} className="mb-1 block text-sm">Room</label>
          <RoomSelect id={ids.room} value={room} onChange={setRoom} />
          {event && room !== (event.locationId ?? "") ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">Changing the room removes the box counts already entered: they belong to the old room&apos;s plan.</p> : null}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={ids.at} className="mb-1 block text-sm">Starts</label>
            <input id={ids.at} type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.dur} className="mb-1 block text-sm">Length</label>
            <select id={ids.dur} value={dur} onChange={(e) => setDur(Number(e.target.value))} className={`${inputCls} w-full`}>
              {[...new Set([...DURATIONS, dur])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor={ids.notes} className="mb-1 block text-sm">Notes</label>
          <textarea id={ids.notes} maxLength={2000} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={`${inputCls} w-full`} />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cams} onChange={(e) => setCams(e.target.checked)} /> Also count by camera while it is on</label>
        {event ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Closed (no more numbers can be entered)</label> : null}
        {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietBtn}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryBtn}>{event ? "Save" : "Add event"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function SeriesFormModal({ series, onClose, onSaved }: { series: AttendanceSeries | null; onClose: () => void; onSaved: () => void }) {
  const ids = { title: useId(), room: useId(), time: useId(), dur: useId(), from: useId(), to: useId() };
  const today = new Date();
  const todayText = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const [title, setTitle] = useState(series?.title ?? "");
  const [room, setRoom] = useState(series?.locationId ?? "");
  const [days, setDays] = useState<number[]>(series?.weekdays ?? [7]);
  const [time, setTime] = useState(series?.startTime ?? "10:30");
  const [dur, setDur] = useState(series?.durationMin ?? 90);
  const [from, setFrom] = useState(series?.startsOn ?? todayText);
  const [to, setTo] = useState(series?.endsOn ?? "");
  const [cams, setCams] = useState(series?.useCameras ?? false);
  const [enabled, setEnabled] = useState(series?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (days.length === 0) return setError("Pick at least one day.");
    setBusy(true);
    setError(null);
    try {
      const body = { title, locationId: room || null, weekdays: days, startTime: time, durationMin: dur, startsOn: from, endsOn: to || null, useCameras: cams, enabled };
      if (series) await sendJson(`/api/attendance/series/${series.id}`, "PATCH", body);
      else await sendJson("/api/attendance/series", "POST", body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={series ? "Edit recurring event" : "Add a recurring event"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label htmlFor={ids.title} className="mb-1 block text-sm">What is it?</label>
          <input id={ids.title} required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} className={`${inputCls} w-full`} placeholder="Sunday morning service" />
        </div>
        <div>
          <label htmlFor={ids.room} className="mb-1 block text-sm">Room</label>
          <RoomSelect id={ids.room} value={room} onChange={setRoom} />
        </div>
        <fieldset>
          <legend className="mb-1 text-sm">Days</legend>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((d) => {
              const on = days.includes(d.n);
              return (
                <button key={d.n} type="button" aria-pressed={on} aria-label={d.full} onClick={() => setDays(on ? days.filter((x) => x !== d.n) : [...days, d.n])} className={`rounded-md border px-2.5 py-1 text-sm ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 dark:border-slate-700"}`}>{d.short}</button>
              );
            })}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={ids.time} className="mb-1 block text-sm">Starts at</label>
            <input id={ids.time} type="time" required value={time} onChange={(e) => setTime(e.target.value)} className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.dur} className="mb-1 block text-sm">Length (minutes)</label>
            <input id={ids.dur} type="number" min={5} max={1440} required value={dur} onChange={(e) => setDur(Number(e.target.value))} className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.from} className="mb-1 block text-sm">From</label>
            <input id={ids.from} type="date" required value={from} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.to} className="mb-1 block text-sm">Until (optional)</label>
            <input id={ids.to} type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${inputCls} w-full`} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cams} onChange={(e) => setCams(e.target.checked)} /> Also count by camera while it is on</label>
        {series ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Keep making new events</label> : null}
        <p className="text-xs text-slate-600 dark:text-slate-300">Times are on the site&apos;s clock. Saving changes the future events nobody has counted yet; past events and counted ones are left as they are.</p>
        {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietBtn}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryBtn}>{series ? "Save" : "Add"}</button>
        </div>
      </form>
    </Modal>
  );
}
