"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Camera, Check, Lock, Minus, Plus, Unlock } from "lucide-react";
import { PERMISSIONS, type AttendanceCamera, type AttendanceEventDetail, type AttendancePlan } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, sendJson, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { inputCls } from "../../../monitoring/network-cisco/cisco-ui";
import { BoxShape, PlanBackdrop } from "../../plan-svg";
import { fmtTime, fmtWhen, getJson, PHASE_LABEL, primaryBtn, quietBtn } from "../../attendance-ui";

/**
 * Entering numbers. The plan shows the room with each count box and its number as you type; the list under it is where the
 * numbers go (one field per box, so it works by keyboard and on a phone). A box tapped on the plan jumps to its field.
 */
export default function EventCountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useViewer();
  const canCount = can(me, PERMISSIONS.ATTENDANCE_WRITE_ANY);
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const [event, setEvent] = useState<AttendanceEventDetail | null>(null);
  const [plan, setPlan] = useState<AttendancePlan | null>(null);
  const [cameras, setCameras] = useState<AttendanceCamera[]>([]);
  const [failed, setFailed] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const fields = useRef<Record<string, HTMLInputElement | null>>({});
  const locationId = event?.locationId ?? null;

  const load = useCallback(async () => {
    const r = await getJson<AttendanceEventDetail>(`/events/${id}`);
    if (r.ok) {
      setEvent(r.data);
      setFailed(null);
    } else setFailed(r.status);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  // Someone else may be counting the same event: take their numbers in (drafts of boxes you are typing in are kept).
  usePoll(load, 10_000, { immediate: false });

  useEffect(() => {
    if (!locationId) return setPlan(null);
    void getJson<AttendancePlan>(`/plans/${locationId}`).then((r) => r.ok && setPlan(r.data));
  }, [locationId]);
  useEffect(() => {
    if (!locationId || !event?.useCameras || !canCount) return setCameras([]);
    void getJson<AttendanceCamera[]>(`/cameras?location=${locationId}`).then((r) => r.ok && setCameras(r.data));
  }, [locationId, event?.useCameras, canCount]);
  usePoll(
    useCallback(() => {
      if (locationId && event?.useCameras && canCount) void getJson<AttendanceCamera[]>(`/cameras?location=${locationId}`).then((r) => r.ok && setCameras(r.data));
    }, [locationId, event?.useCameras, canCount]),
    30_000,
    { immediate: false },
  );

  const rows = useMemo(() => {
    if (!event) return [];
    if (plan && plan.boxes.length > 0) return plan.boxes.map((b) => ({ key: b.id, boxId: b.id as string | null, label: b.label, capacity: b.capacity }));
    return [{ key: "", boxId: null as string | null, label: "Whole room", capacity: null as number | null }];
  }, [event, plan]);

  const current = (key: string): number | null => (drafts[key] !== undefined && drafts[key] !== "" ? Number(drafts[key]) : (event?.latest[key] ?? null));
  const dirty = rows.filter((r) => drafts[r.key] !== undefined && drafts[r.key] !== "" && Number(drafts[r.key]) !== event?.latest[r.key]);
  const total = rows.reduce((s, r) => s + (current(r.key) ?? 0), 0);
  const anyNumber = rows.some((r) => current(r.key) !== null);
  const closed = event?.closed ?? false;
  const editable = canCount && !closed;

  function setDraft(key: string, value: string) {
    if (value !== "" && !/^\d{1,6}$/.test(value)) return;
    setDrafts((d) => ({ ...d, [key]: value }));
    setSaved(null);
  }
  function bump(key: string, by: number) {
    const base = current(key) ?? 0;
    setDraft(key, String(Math.max(0, base + by)));
  }

  async function save() {
    if (dirty.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const next = await sendJson<AttendanceEventDetail>(`/api/attendance/events/${id}/counts`, "POST", { entries: dirty.map((r) => ({ boxId: r.boxId, count: Number(drafts[r.key]), note: "" })) });
      setEvent(next);
      setDrafts((d) => {
        const copy = { ...d };
        for (const r of dirty) delete copy[r.key];
        return copy;
      });
      setSaved(`Saved ${dirty.length} ${dirty.length === 1 ? "number" : "numbers"} at ${fmtTime(new Date().toISOString())}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function setClosed(value: boolean) {
    setBusy(true);
    setError(null);
    try {
      setEvent(await sendJson<AttendanceEventDetail>(`/api/attendance/events/${id}`, "PATCH", { closed: value }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (failed === 404) return <p className="text-sm">That event does not exist. <Link className="underline" href="/attendance/events">Back to events</Link></p>;
  if (failed === 403) return <p className="text-sm">Your groups do not include Attendance.</p>;
  if (!event) return <p className="text-sm text-slate-600 dark:text-slate-300">Loading…</p>;

  const hasPlan = !!plan && (plan.objects.length > 0 || plan.boxes.length > 0 || plan.hasImage);
  const cameraNow = cameras.reduce((s, c) => s + (c.lastCount ?? 0), 0);
  const manualEntries = event.entries.filter((e) => e.source === "manual");

  return (
    <div className="space-y-6">
      <Link href="/attendance/events" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden /> Events</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageTitle icon={Check}>{event.title}</PageTitle>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {fmtWhen(event.startsAt)} to {fmtTime(event.endsAt)} · {event.locationName ?? "No room"} · {closed ? "Closed" : PHASE_LABEL[event.phase]}
          </p>
          {event.notes ? <p className="mt-1 text-sm">{event.notes}</p> : null}
        </div>
        {admin ? (
          <button onClick={() => void setClosed(!closed)} disabled={busy} className={quietBtn}>
            {closed ? <><Unlock className="h-4 w-4" aria-hidden /> Reopen</> : <><Lock className="h-4 w-4" aria-hidden /> Close this event</>}
          </button>
        ) : null}
      </div>

      {closed ? <p className="rounded-md border border-slate-300 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-900">This event is closed, so its figure is final.{admin ? " Reopen it to change a number." : ""}</p> : null}
      {!canCount && event.phase === "now" && event.counts.figure === null ? <p className="rounded-md border border-slate-300 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-900">This event is on now. Its numbers are shown here once it has ended.</p> : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          {hasPlan && plan ? (
            <section aria-label="Floor plan" className="rounded-md border border-slate-300 p-2 dark:border-slate-800">
              <svg viewBox={`0 0 ${plan.widthFt} ${plan.depthFt}`} role="img" aria-label={`Floor plan of ${plan.locationName}${anyNumber ? `, ${total} counted` : ""}. The numbers are in the list.`} className="h-auto w-full text-slate-700 dark:text-slate-300">
                <PlanBackdrop plan={plan} objects={plan.objects}>
                  {plan.boxes.map((b) => (
                    <g
                      key={b.id}
                      onClick={() => {
                        setSelected(b.id);
                        fields.current[b.id]?.focus();
                        fields.current[b.id]?.select();
                      }}
                      style={{ cursor: editable ? "pointer" : "default" }}
                    >
                      <BoxShape b={b} value={current(b.id)} selected={selected === b.id} />
                    </g>
                  ))}
                </PlanBackdrop>
              </svg>
            </section>
          ) : locationId && plan ? (
            <p className="rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">This room has no floor plan yet, so there is one number for the whole room.{admin ? <> <Link className="underline" href={`/attendance/plans/${locationId}`}>Draw its plan</Link>.</> : null}</p>
          ) : null}

          <section aria-labelledby="counts-h">
            <div className="mb-2 flex items-end justify-between">
              <h2 id="counts-h" className="text-lg font-semibold">{rows.length > 1 ? "Count by section" : "Count"}</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">Total <strong className="text-xl text-slate-900 dark:text-slate-100">{anyNumber ? total : "-"}</strong></p>
            </div>
            <ul className="divide-y divide-slate-200 rounded-md border border-slate-300 dark:divide-slate-800 dark:border-slate-800">
              {rows.map((r) => {
                const draft = drafts[r.key];
                const last = [...manualEntries].reverse().find((e) => (e.boxId ?? "") === r.key);
                const over = r.capacity !== null && current(r.key) !== null && current(r.key)! > r.capacity;
                return (
                  <li key={r.key} className={`flex flex-wrap items-center justify-between gap-3 p-3 ${selected === r.key ? "bg-brand-50 dark:bg-brand-950/30" : ""}`}>
                    <div className="min-w-0">
                      <label htmlFor={`box-${r.key || "room"}`} className="font-medium">{r.label}</label>
                      <div className="text-xs text-slate-600 dark:text-slate-300">
                        {last ? `${last.count} at ${fmtTime(last.at)}${last.byName ? ` by ${last.byName}` : ""}` : "Not counted yet"}
                        {r.capacity !== null ? ` · seats ${r.capacity}` : ""}
                      </div>
                      {over ? <div className="text-xs text-red-700 dark:text-red-300">More than the {r.capacity} seats. Check the number.</div> : null}
                    </div>
                    {editable ? (
                      <div className="flex items-center gap-1.5">
                        <button type="button" onClick={() => bump(r.key, -1)} className={quietBtn} aria-label={`One fewer in ${r.label}`}><Minus className="h-4 w-4" aria-hidden /></button>
                        <input
                          id={`box-${r.key || "room"}`}
                          ref={(el) => {
                            fields.current[r.key] = el;
                          }}
                          inputMode="numeric"
                          pattern="[0-9]*"
                          autoComplete="off"
                          value={draft ?? (event.latest[r.key] !== undefined ? String(event.latest[r.key]) : "")}
                          onFocus={() => setSelected(r.key)}
                          onChange={(e) => setDraft(r.key, e.target.value.trim())}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void save();
                            }
                          }}
                          className={`${inputCls} w-24 text-center text-lg font-semibold`}
                        />
                        <button type="button" onClick={() => bump(r.key, 1)} className={quietBtn} aria-label={`One more in ${r.label}`}><Plus className="h-4 w-4" aria-hidden /></button>
                      </div>
                    ) : (
                      <span className="text-2xl font-semibold">{event.latest[r.key] ?? "-"}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            {editable ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button onClick={() => void save()} disabled={busy || dirty.length === 0} className={primaryBtn}>{dirty.length ? `Save ${dirty.length} ${dirty.length === 1 ? "number" : "numbers"}` : "Save"}</button>
                {dirty.length > 0 ? <button onClick={() => setDrafts({})} className={quietBtn}>Discard</button> : null}
                <span role="status" aria-live="polite" className="text-sm text-green-700 dark:text-green-400">{saved}</span>
              </div>
            ) : null}
            {error ? <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p> : null}
          </section>
        </div>

        <aside className="space-y-6">
          <section className="rounded-md border border-slate-300 p-4 dark:border-slate-800" aria-label="Figure">
            <h2 className="text-sm text-slate-600 dark:text-slate-300">Attendance figure</h2>
            <p className="text-4xl font-semibold">{event.counts.figure ?? "-"}</p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {event.counts.figureSource === "manual" ? "Counted by a person." : event.counts.figureSource === "camera" ? "From the cameras' peak: nobody has counted." : "Nothing counted yet."}
              {event.counts.manual !== null && event.counts.cameraPeak !== null ? ` Cameras saw up to ${event.counts.cameraPeak}.` : ""}
            </p>
          </section>

          {cameras.length > 0 ? (
            <section aria-labelledby="cams-h" className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
              <h2 id="cams-h" className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Camera className="h-4 w-4" aria-hidden /> Cameras (now {cameraNow})</h2>
              <ul className="space-y-2 text-sm">
                {cameras.map((c) => (
                  <li key={c.id} className="flex justify-between gap-2">
                    <span>{c.name}</span>
                    <span className={c.lastError ? "text-red-700 dark:text-red-300" : ""}>{c.lastError ? "problem" : c.lastCount === null ? "no reading" : `${c.lastCount} at ${c.lastReadAt ? fmtTime(c.lastReadAt) : ""}`}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">A camera is read every minute or so while the event is on. Cameras that overlap count the same person twice: use each one&apos;s zone.</p>
            </section>
          ) : null}

          {manualEntries.length > 0 ? (
            <details className="rounded-md border border-slate-300 p-4 text-sm dark:border-slate-800">
              <summary className="cursor-pointer font-semibold">History ({manualEntries.length})</summary>
              <ul className="mt-2 space-y-1">
                {[...manualEntries].reverse().map((e) => (
                  <li key={e.id} className="flex justify-between gap-2"><span>{fmtTime(e.at)} {e.boxLabel ?? "Whole room"}{e.byName ? ` (${e.byName})` : ""}</span><span className="font-medium">{e.count}</span></li>
                ))}
              </ul>
            </details>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
