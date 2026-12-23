"use client";

import { use, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlignHorizontalJustifyCenter, ArrowLeft, Camera, ImageUp, Undo2, Wand2 } from "lucide-react";
import { FISHEYE_LENSES, fisheyeSchema, type AlignResult, type AttendanceCamera, type AttendancePlan, type Fisheye } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { inputCls } from "../../../../monitoring/network-cisco/cisco-ui";
import { primaryBtn, quietBtn, useAttendance } from "../../../attendance-ui";
import { fisheyeRingFraction } from "./fisheye-math";

type Setups = Record<string, Fisheye | null>;

const defaults = (plan: AttendancePlan, index: number): Fisheye => fisheyeSchema.parse({ x: Math.round((plan.widthFt * (index + 1)) / 3), y: Math.round(plan.depthFt / 2), heightFt: 12 });

/**
 * A room's picture made from its ceiling fisheye cameras (docs/attendance.md, "Fisheye cameras"). Each camera is placed on the plan,
 * told its height and lens, and shown flattened and blended with the others as a live preview; nothing is kept until "Use this
 * as the room picture". The preview is drawn by the vision service from the cameras' latest pictures.
 */
export default function BackgroundPage({ params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = use(params);
  const plan = useAttendance<AttendancePlan>(`/plans/${locationId}`);
  const cams = useAttendance<AttendanceCamera[]>(`/cameras?location=${locationId}`);
  return (
    <div className="space-y-4">
      <Link href={`/attendance/plans/${locationId}`} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden /> Back to the plan</Link>
      {plan.failed === 403 || cams.failed === 403 ? <p className="text-sm">Only an Attendance admin can build the room picture.</p> : null}
      {plan.data && cams.data ? <Builder plan={plan.data} cameras={cams.data} reload={cams.reload} /> : plan.failed || cams.failed ? null : <p className="text-sm text-slate-600 dark:text-slate-300">Loading…</p>}
    </div>
  );
}

function Builder({ plan, cameras, reload }: { plan: AttendancePlan; cameras: AttendanceCamera[]; reload: () => Promise<void> }) {
  const [setups, setSetups] = useState<Setups>(() => Object.fromEntries(cameras.map((c) => [c.id, c.fisheye])));
  const [selected, setSelected] = useState<string | null>(cameras.find((c) => c.fisheye)?.id ?? cameras[0]?.id ?? null);
  const [preview, setPreview] = useState<{ url: string; covered: number | null } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stamp, setStamp] = useState(0);
  // The settings as they were before "Line the cameras up", so it can be undone; and what it said about each camera.
  const [beforeAlign, setBeforeAlign] = useState<Setups | null>(null);
  const [alignNotes, setAlignNotes] = useState<AlignResult["cameras"] | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragId = useRef<string | null>(null);

  const used = useMemo(() => cameras.filter((c) => setups[c.id] && c.hasPicture), [cameras, setups]);
  const key = JSON.stringify(used.map((c) => [c.id, setups[c.id]])) + stamp;
  const sel = cameras.find((c) => c.id === selected) ?? null;
  const selSetup = sel ? setups[sel.id] ?? null : null;

  // The preview follows every change, a moment after the last one.
  useEffect(() => {
    if (used.length === 0) {
      setPreview(null);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      setPreviewBusy(true);
      try {
        const res = await fetch(`/api/attendance/plans/${plan.locationId}/background/preview`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cameras: used.map((c) => ({ cameraId: c.id, fisheye: setups[c.id] })) }),
          signal: ctl.signal,
        });
        if (!res.ok) {
          const j = (await res.json().catch(() => null)) as { message?: string } | null;
          setMessage({ ok: false, text: j?.message ?? `The preview failed (${res.status}).` });
          return;
        }
        const info = JSON.parse(res.headers.get("x-compose-info") ?? "{}") as { covered?: number };
        const url = URL.createObjectURL(await res.blob());
        setPreview((old) => {
          if (old) URL.revokeObjectURL(old.url);
          return { url, covered: typeof info.covered === "number" ? info.covered : null };
        });
        setMessage(null);
      } catch (err) {
        if ((err as Error).name !== "AbortError") setMessage({ ok: false, text: (err as Error).message });
      } finally {
        if (!ctl.signal.aborted) setPreviewBusy(false);
      }
    }, 500);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
    // `key` carries everything the preview depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, plan.locationId]);

  const patch = (id: string, p: Partial<Fisheye>) => setSetups((s) => ({ ...s, [id]: s[id] ? { ...s[id]!, ...p } : s[id] ?? null }));
  const toggle = (c: AttendanceCamera, on: boolean) => setSetups((s) => ({ ...s, [c.id]: on ? (c.fisheye ?? defaults(plan, cameras.indexOf(c))) : null }));

  function pointOf(e: { clientX: number; clientY: number }) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return { x: Math.max(0, Math.min(plan.widthFt, Math.round(p.x * 4) / 4)), y: Math.max(0, Math.min(plan.depthFt, Math.round(p.y * 4) / 4)) };
  }

  async function snapshot(c: AttendanceCamera) {
    setBusy(true);
    setMessage(null);
    try {
      await sendJson(`/api/attendance/cameras/${c.id}/snapshot`, "POST");
      await reload();
      setStamp(Date.now());
    } catch (err) {
      setMessage({ ok: false, text: `${c.name}: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  }
  async function uploadPicture(c: AttendanceCamera, file: File) {
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/attendance/cameras/${c.id}/picture`, { method: "POST", body: form, credentials: "same-origin" });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `The upload failed (${res.status}).`);
      await reload();
      setStamp(Date.now());
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function alignCameras() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await sendJson<AlignResult>(`/api/attendance/plans/${plan.locationId}/background/align`, "POST", { cameras: used.map((c) => ({ cameraId: c.id, fisheye: setups[c.id] })) });
      const moved = out.cameras.filter((c) => c.moved);
      setBeforeAlign(setups);
      setAlignNotes(out.cameras);
      setSetups((cur) => ({ ...cur, ...Object.fromEntries(moved.map((c) => [c.cameraId, c.fisheye])) }));
      setMessage({ ok: true, text: moved.length ? `Moved ${moved.length} camera${moved.length === 1 ? "" : "s"}. Check the preview, then use it or undo.` : "The cameras already agree as well as they can." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  function undoAlign() {
    if (beforeAlign) setSetups(beforeAlign);
    setBeforeAlign(null);
    setAlignNotes(null);
    setMessage({ ok: true, text: "Back to the settings from before." });
  }
  async function apply() {
    if (plan.hasImage && !window.confirm("This replaces the room's current picture. Continue?")) return;
    setBusy(true);
    setMessage(null);
    try {
      await sendJson(`/api/attendance/plans/${plan.locationId}/background`, "POST", { cameras: used.map((c) => ({ cameraId: c.id, fisheye: setups[c.id] })) });
      await reload();
      setMessage({ ok: true, text: "The room picture is saved. Open the plan to see it under the drawing." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Room picture from cameras</h1>
          <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-300">
            For cameras on the ceiling that look straight down through a fisheye lens. Tick each camera, drag it to where it hangs, and tell the
            screen its height and which way its picture is turned; the pictures are flattened and blended below. Take the pictures while the room is empty.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span role="status" aria-live="polite" className={`text-sm ${message?.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-300"}`}>{message?.text}</span>
          {beforeAlign ? <button onClick={undoAlign} disabled={busy} className={quietBtn}><Undo2 className="h-4 w-4" aria-hidden /> Undo the line-up</button> : null}
          <button onClick={() => void alignCameras()} disabled={busy || used.length < 2} className={quietBtn} title={used.length < 2 ? "Needs two cameras with pictures that see some of the same floor" : undefined}><AlignHorizontalJustifyCenter className="h-4 w-4" aria-hidden /> Line the cameras up</button>
          <button onClick={() => void apply()} disabled={busy || used.length === 0} className={primaryBtn}><Wand2 className="h-4 w-4" aria-hidden /> Use this as the room picture</button>
        </div>
      </div>

      {cameras.length === 0 ? (
        <p className="text-sm">This room has no cameras yet. <Link href="/attendance/cameras" className="text-brand-700 underline dark:text-brand-300">Add one on the Cameras page</Link> first.</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div>
            <svg
              ref={svgRef}
              role="group"
              aria-label="Room with its cameras"
              viewBox={`${-2} ${-2} ${plan.widthFt + 4} ${plan.depthFt + 4}`}
              className="w-full touch-none rounded-md border border-slate-300 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              style={{ aspectRatio: `${plan.widthFt + 4} / ${plan.depthFt + 4}` }}
              onPointerMove={(e) => {
                const id = dragId.current;
                if (!id) return;
                const p = pointOf(e);
                patch(id, { x: p.x, y: p.y });
              }}
              onPointerUp={() => (dragId.current = null)}
            >
              <rect x={0} y={0} width={plan.widthFt} height={plan.depthFt} fill="currentColor" fillOpacity={0.04} stroke="currentColor" strokeOpacity={0.5} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
              {preview ? <image href={preview.url} x={0} y={0} width={plan.widthFt} height={plan.depthFt} preserveAspectRatio="none" /> : null}
              {used.map((c) => {
                const f = setups[c.id]!;
                const on = c.id === selected;
                const len = Math.max(2, Math.min(plan.widthFt, plan.depthFt) / 18);
                const a = (f.rotationDeg * Math.PI) / 180;
                return (
                  <g
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${c.name} at ${f.x} feet across and ${f.y} feet down. Arrow keys move it.`}
                    style={{ cursor: "grab" }}
                    onPointerDown={(e) => {
                      setSelected(c.id);
                      dragId.current = c.id;
                      (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture?.(e.pointerId);
                    }}
                    onKeyDown={(e) => {
                      const step = e.shiftKey ? 5 : 1;
                      const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
                      if (!d[e.key]) return;
                      e.preventDefault();
                      patch(c.id, { x: Math.max(0, Math.min(plan.widthFt, f.x + d[e.key]![0])), y: Math.max(0, Math.min(plan.depthFt, f.y + d[e.key]![1])) });
                    }}
                    onFocus={() => setSelected(c.id)}
                  >
                    <circle cx={f.x} cy={f.y} r={len * 0.7} fill={on ? "#2563eb" : "#fff"} stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                    <line x1={f.x} y1={f.y} x2={f.x + Math.sin(a) * len * 1.8} y2={f.y - Math.cos(a) * len * 1.8} stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                  </g>
                );
              })}
            </svg>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
              {previewBusy ? "Drawing the preview…" : preview ? `The cameras together see ${preview.covered === null ? "part of" : `${Math.round(preview.covered * 100)} % of`} the room. The line from each camera points to the top of its picture.` : "Tick a camera that has a picture to see the room."}
            </p>
          </div>

          <div className="space-y-3">
            <ul className="space-y-1">
              {cameras.map((c) => (
                <li key={c.id} className={`rounded-md border p-2 text-sm ${c.id === selected ? "border-brand-600" : "border-slate-300 dark:border-slate-700"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={!!setups[c.id]} onChange={(e) => { toggle(c, e.target.checked); setSelected(c.id); }} />
                      <span className="font-medium">{c.name}</span>
                    </label>
                    <button className="text-xs underline" onClick={() => setSelected(c.id)} aria-pressed={c.id === selected}>Set up</button>
                  </div>
                  {!c.hasPicture ? <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">No picture yet.</p> : null}
                </li>
              ))}
            </ul>
            {alignNotes ? (
              <section aria-labelledby="align-h" className="rounded-md border border-slate-300 p-2 text-xs dark:border-slate-700">
                <h2 id="align-h" className="mb-1 text-sm font-semibold">What lining up did</h2>
                <ul className="space-y-1">
                  {alignNotes.map((n) => {
                    const cam = cameras.find((c) => c.id === n.cameraId);
                    const was = beforeAlign?.[n.cameraId];
                    return (
                      <li key={n.cameraId}>
                        <strong>{cam?.name ?? "Camera"}:</strong> {n.note}
                        {n.moved && was ? ` Moved ${Math.hypot(n.fisheye.x - was.x, n.fisheye.y - was.y).toFixed(1)} ft, turned ${(n.fisheye.rotationDeg - was.rotationDeg).toFixed(1)} degrees, height ${was.heightFt} to ${n.fisheye.heightFt} ft.` : ""}
                        {n.before !== null && n.after !== null ? ` Mismatch ${Math.round(n.before * 100)} % to ${Math.round(n.after * 100)} %.` : ""}
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1 text-slate-600 dark:text-slate-300">It needs a floor with something to see, such as carpet, tape or chairs. A bare floor, or little in common between two cameras, leaves them alone.</p>
              </section>
            ) : null}
            {sel ? <CameraPanel camera={sel} setup={selSetup} stamp={stamp} busy={busy} onPatch={(p) => patch(sel.id, p)} onSnapshot={() => void snapshot(sel)} onUpload={(f) => void uploadPicture(sel, f)} /> : null}
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange, step = 1, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  const id = useId();
  return (
    <label htmlFor={id} className="text-xs">{label}
      <input id={id} type="number" step={step} min={min} max={max} value={Number.isFinite(value) ? value : 0} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(v); }} className={`${inputCls} mt-0.5 w-full py-1`} />
    </label>
  );
}

function CameraPanel({ camera, setup, stamp, busy, onPatch, onSnapshot, onUpload }: { camera: AttendanceCamera; setup: Fisheye | null; stamp: number; busy: boolean; onPatch: (p: Partial<Fisheye>) => void; onSnapshot: () => void; onUpload: (f: File) => void }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const lensId = useId();
  const ring = setup ? fisheyeRingFraction(setup) : 0;
  return (
    <section aria-label={`${camera.name} picture and lens`} className="space-y-2 rounded-md border border-slate-300 p-2 dark:border-slate-700">
      <div className="flex flex-wrap gap-2">
        <button className={quietBtn} onClick={onSnapshot} disabled={busy}><Camera className="h-4 w-4" aria-hidden /> Take a picture now</button>
        <button className={quietBtn} onClick={() => fileRef.current?.click()} disabled={busy}><ImageUp className="h-4 w-4" aria-hidden /> Use a saved picture</button>
        <input ref={fileRef} type="file" accept="image/jpeg" className="sr-only" aria-label={`A JPEG picture for ${camera.name}`} tabIndex={-1} onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ""; }} />
      </div>
      {camera.hasPicture ? (
        <div className="relative overflow-hidden rounded-sm bg-black">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/attendance/cameras/${camera.id}/picture?v=${stamp}`} alt={`What ${camera.name} sees`} className="block h-auto w-full" onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
          {setup && size ? (
            <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
              <circle cx={setup.cx * size.w} cy={setup.cy * size.h} r={setup.radius * Math.min(size.w, size.h)} fill="none" stroke="#38bdf8" strokeWidth={Math.max(2, size.w / 400)} />
              <circle cx={setup.cx * size.w} cy={setup.cy * size.h} r={ring * setup.radius * Math.min(size.w, size.h)} fill="none" stroke="#facc15" strokeWidth={Math.max(2, size.w / 400)} strokeDasharray="12 8" />
              <line x1={setup.cx * size.w} y1={setup.cy * size.h} x2={setup.cx * size.w} y2={setup.cy * size.h - setup.radius * Math.min(size.w, size.h)} stroke="#38bdf8" strokeWidth={Math.max(2, size.w / 400)} />
            </svg>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-300">No picture yet. Take one, or use a JPEG saved from the camera&apos;s own app.</p>
      )}
      {setup ? (
        <>
          <p className="text-xs text-slate-600 dark:text-slate-300">The blue circle should follow the edge of the round picture; the yellow ring is as far out as the room picture uses.</p>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Across (ft)" value={setup.x} step={0.25} onChange={(x) => onPatch({ x })} />
            <Field label="Down (ft)" value={setup.y} step={0.25} onChange={(y) => onPatch({ y })} />
            <Field label="Height above the floor (ft)" value={setup.heightFt} step={0.5} min={1} max={200} onChange={(heightFt) => onPatch({ heightFt })} />
            <Field label="Turn (degrees)" value={setup.rotationDeg} step={5} min={-360} max={360} onChange={(rotationDeg) => onPatch({ rotationDeg })} />
            <Field label="Circle across (%)" value={Math.round(setup.cx * 1000) / 10} step={0.5} min={0} max={100} onChange={(v) => onPatch({ cx: v / 100 })} />
            <Field label="Circle down (%)" value={Math.round(setup.cy * 1000) / 10} step={0.5} min={0} max={100} onChange={(v) => onPatch({ cy: v / 100 })} />
            <Field label="Circle size (%)" value={Math.round(setup.radius * 1000) / 10} step={0.5} min={5} max={100} onChange={(v) => onPatch({ radius: v / 100 })} />
            <Field label="Field of view (degrees)" value={setup.fovDeg} step={5} min={60} max={240} onChange={(fovDeg) => onPatch({ fovDeg })} />
            <Field label="Use up to (degrees from straight down)" value={setup.maxAngleDeg} step={5} min={5} max={85} onChange={(maxAngleDeg) => onPatch({ maxAngleDeg })} />
            <label htmlFor={lensId} className="text-xs">Lens type
              <select id={lensId} value={setup.lens} onChange={(e) => onPatch({ lens: e.target.value as Fisheye["lens"] })} className={`${inputCls} mt-0.5 w-full py-1`}>
                {FISHEYE_LENSES.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={setup.flip} onChange={(e) => onPatch({ flip: e.target.checked })} /> Mirror the picture</label>
          <p className="text-xs text-slate-600 dark:text-slate-300">If straight lines bend in the preview, try another lens type. If the room looks turned or mirrored, change Turn or Mirror.</p>
        </>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-300">Tick the camera in the list to use it for the room picture.</p>
      )}
    </section>
  );
}
