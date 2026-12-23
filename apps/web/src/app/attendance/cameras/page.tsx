"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Armchair, Camera, ImageMinus, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { PERMISSIONS, type AttendanceCamera } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, sendJson, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { fmtTime, primaryBtn, quietBtn, useAttendance } from "../attendance-ui";
import { CameraFormModal } from "./camera-form";

interface Vision {
  configured: boolean;
  ok: boolean;
  error: string | null;
  model: string | null;
}

/** Cameras that count people for events that use them. Admins add and tune them; counters can see what each camera saw last. */
export default function CamerasPage() {
  const me = useViewer();
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const cams = useAttendance<AttendanceCamera[]>("/cameras");
  const vision = useAttendance<Vision>(admin ? "/vision" : null);
  const [editing, setEditing] = useState<AttendanceCamera | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);
  const reload = cams.reload;
  usePoll(useCallback(() => void reload(), [reload]), 30_000, { immediate: false });

  async function readNow(c: AttendanceCamera) {
    setBusy(c.id);
    setError(null);
    try {
      await sendJson(`/api/attendance/cameras/${c.id}/read`, "POST");
    } catch (err) {
      setError(`${c.name}: ${(err as Error).message}`);
    } finally {
      await reload();
      setStamp(Date.now());
      setBusy(null);
    }
  }
  async function reference(c: AttendanceCamera, keep: boolean) {
    setBusy(c.id);
    setError(null);
    try {
      await sendJson(`/api/attendance/cameras/${c.id}/reference`, keep ? "POST" : "DELETE");
    } catch (err) {
      setError(`${c.name}: ${(err as Error).message}`);
    } finally {
      await reload();
      setBusy(null);
    }
  }
  async function remove(c: AttendanceCamera) {
    if (!window.confirm(`Remove the camera "${c.name}"? Counts already read from it stay with their events.`)) return;
    try {
      await sendJson(`/api/attendance/cameras/${c.id}`, "DELETE");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const v = vision.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={Camera}>Cameras</PageTitle>
          <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
            While an event that counts by camera is on, each camera in its room is read about once a minute and the people in the picture are counted. Several side-on cameras can cover one large room: draw a zone on each so a person is only counted by one of them. Ceiling fisheye cameras need no zones: each counts the people it is nearest to straight down over, so one person under two cameras is counted once.
          </p>
        </div>
        {admin ? <button onClick={() => setEditing("new")} className={primaryBtn}><Plus className="h-4 w-4" aria-hidden /> Add a camera</button> : null}
      </div>

      {admin && v && !v.configured ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          This install has no people detector address (<code>VISION_URL</code> is empty). Cameras can be added now and will read once it is set.
        </p>
      ) : null}
      {admin && v?.configured && !v.ok ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">The people detector is not answering{v.error ? `: ${v.error}` : ""}.</p> : null}
      {admin && v?.ok ? <p className="text-xs text-slate-600 dark:text-slate-300">People detector running{v.model ? ` (${v.model})` : ""}.</p> : null}
      {error ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</p> : null}
      {cams.data === null ? <p className="text-sm text-slate-600 dark:text-slate-300">{cams.failed === 403 ? "Only counters and admins can see cameras." : "Loading…"}</p> : null}
      {cams.data?.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">No cameras yet.</p> : null}

      <ul className="grid gap-4 md:grid-cols-2">
        {(cams.data ?? []).map((c) => (
          <li key={c.id} className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">{c.name} {!c.enabled ? <span className="ml-1 rounded-sm bg-slate-200 px-1.5 py-0.5 text-xs dark:bg-slate-700">off</span> : null}</div>
                <div className="text-xs text-slate-600 dark:text-slate-300">{c.locationName} · {c.unifiCameraId ? "UniFi Protect" : "address saved"} · every {c.intervalSec} s · confidence {Math.round(c.confidence * 100)}%{c.fisheye ? " · ceiling fisheye" : c.zone ? " · zone set" : ""}</div>
              </div>
              {admin ? (
                <div className="flex shrink-0 gap-1">
                  <button onClick={() => void readNow(c)} disabled={busy === c.id} className={quietBtn} aria-label={`Read ${c.name} now`}><RefreshCw className={`h-4 w-4 ${busy === c.id ? "animate-spin" : ""}`} aria-hidden /></button>
                  <button onClick={() => setEditing(c)} className={quietBtn} aria-label={`Edit ${c.name}`}><Pencil className="h-4 w-4" aria-hidden /></button>
                  <button onClick={() => void remove(c)} className={quietBtn} aria-label={`Remove ${c.name}`}><Trash2 className="h-4 w-4" aria-hidden /></button>
                </div>
              ) : null}
            </div>
            {c.hasPicture ? <CameraPicture camera={c} stamp={stamp} /> : <p className="mt-2 rounded-sm bg-slate-100 p-6 text-center text-sm text-slate-600 dark:bg-slate-900 dark:text-slate-400">No picture yet.{admin ? " Press the refresh button to read it now." : ""}</p>}
            {c.fisheye ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span>{c.hasReference && c.referenceAt ? `Empty-room picture kept ${fmtTime(c.referenceAt)}.` : "No empty-room picture: a seat with a coat or bag on it reads as free."}</span>
                {admin && c.hasPicture ? <button onClick={() => void reference(c, true)} disabled={busy === c.id} className={quietBtn}><ImageMinus className="h-4 w-4" aria-hidden /> Keep this picture as the empty room</button> : null}
                {admin && c.hasReference ? <button onClick={() => void reference(c, false)} disabled={busy === c.id} className={quietBtn}>Forget it</button> : null}
                {c.hasPicture ? <Link href={`/attendance/seats/${c.locationId}`} className="inline-flex items-center gap-1 text-brand-700 underline dark:text-brand-300"><Armchair className="h-4 w-4" aria-hidden /> Seat view</Link> : null}
              </div>
            ) : null}
            <p className="mt-2 text-sm">
              {c.lastError ? <span className="text-red-700 dark:text-red-300">{c.lastError}</span> : c.lastCount !== null ? <><strong className="text-lg">{c.lastCount}</strong> people at {c.lastReadAt ? fmtTime(c.lastReadAt) : ""}{c.fisheye && c.people.length > c.lastCount ? ` (${c.people.length} seen; the rest are another camera's, or out of the room, or too doubtful)` : ""}</> : "Not read yet."}
            </p>
          </li>
        ))}
      </ul>
      {editing ? <CameraFormModal camera={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} /> : null}
    </div>
  );
}

/** The last picture with a box on each person counted (green) and each one left out (gray: unsure, or outside the zone). A fisheye camera marks each person with a dot where they stand instead. */
export function CameraPicture({ camera, stamp = 0 }: { camera: AttendanceCamera; stamp?: number }) {
  return (
    <div className="relative mt-2 overflow-hidden rounded-sm bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/attendance/cameras/${camera.id}/picture?t=${encodeURIComponent(camera.lastReadAt ?? "")}${stamp}`} alt={`${camera.name}, last picture`} className="block h-auto w-full" />
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        {camera.zone ? <polygon points={camera.zone.map((p) => `${p.x},${p.y}`).join(" ")} fill="#2563eb" fillOpacity={0.12} stroke="#60a5fa" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
        {camera.people.filter((p) => p.u !== null && p.v !== null).map((p, i) => {
          const counted = p.own === true && p.score >= camera.confidence;
          return <circle key={`p${i}`} cx={p.u!} cy={p.v!} r={counted ? 0.014 : 0.01} fill={counted ? "#22c55e" : "none"} stroke={counted ? "#14532d" : "#9ca3af"} strokeWidth={2} vectorEffect="non-scaling-stroke" />;
        })}
        {camera.detections.filter((d) => d.score >= 0.1).map((d, i) => {
          const counted = d.score >= camera.confidence && insideZoneFeet(camera, d);
          return <rect key={i} x={d.x} y={d.y} width={d.w} height={d.h} fill="none" stroke={counted ? "#22c55e" : "#9ca3af"} strokeWidth={counted ? 2 : 1} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
    </div>
  );
}

function insideZoneFeet(camera: AttendanceCamera, d: { x: number; y: number; w: number; h: number }): boolean {
  const zone = camera.zone;
  if (!zone) return true;
  const px = d.x + d.w / 2;
  const py = d.y + d.h;
  let inside = false;
  for (let i = 0, j = zone.length - 1; i < zone.length; j = i++) {
    const a = zone[i]!;
    const b = zone[j]!;
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
