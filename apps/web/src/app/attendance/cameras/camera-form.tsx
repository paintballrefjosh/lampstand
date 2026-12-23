"use client";

import { useId, useState } from "react";
import { Undo2 } from "lucide-react";
import { SAVED_CAMERA_URL, type AttendanceCamera, type CameraZone } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal, inputCls } from "../../monitoring/network-cisco/cisco-ui";
import { primaryBtn, quietBtn, useAttendance } from "../attendance-ui";

interface RoomRow {
  locationId: string;
  name: string;
}
interface UnifiReply {
  enabled: boolean;
  cameras: Array<{ id: string; name: string; online: boolean; model: string | null }>;
  error: string | null;
}

export function CameraFormModal({ camera, onClose, onSaved }: { camera: AttendanceCamera | null; onClose: () => void; onSaved: () => void }) {
  const ids = { name: useId(), room: useId(), url: useId(), unifi: useId(), every: useId(), conf: useId() };
  const rooms = useAttendance<RoomRow[]>("/rooms");
  const unifi = useAttendance<UnifiReply>("/cameras/unifi");
  const [name, setName] = useState(camera?.name ?? "");
  const [room, setRoom] = useState(camera?.locationId ?? "");
  const [source, setSource] = useState<"url" | "unifi">(camera?.unifiCameraId ? "unifi" : "url");
  const [url, setUrl] = useState("");
  const [unifiId, setUnifiId] = useState(camera?.unifiCameraId ?? "");
  const [every, setEvery] = useState(camera?.intervalSec ?? 60);
  const [conf, setConf] = useState(camera?.confidence ?? 0.4);
  const [enabled, setEnabled] = useState(camera?.enabled ?? true);
  const [zone, setZone] = useState<CameraZone | null>(camera?.zone ?? null);
  const [pts, setPts] = useState<CameraZone>(camera?.zone ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const finalZone = pts.length >= 3 ? pts : null;
      const common = { name, locationId: room, intervalSec: every, confidence: conf, enabled, zone: finalZone };
      if (camera) {
        await sendJson(`/api/attendance/cameras/${camera.id}`, "PATCH", {
          ...common,
          ...(source === "unifi" ? { unifiCameraId: unifiId || null } : url.trim() ? { sourceUrl: url.trim() } : camera.hasSourceUrl ? { sourceUrl: SAVED_CAMERA_URL } : {}),
        });
      } else {
        await sendJson("/api/attendance/cameras", "POST", source === "unifi" ? { ...common, unifiCameraId: unifiId || null, sourceUrl: "" } : { ...common, sourceUrl: url.trim() });
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={camera ? `Edit ${camera.name}` : "Add a camera"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label htmlFor={ids.name} className="mb-1 block text-sm">Name</label>
          <input id={ids.name} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={`${inputCls} w-full`} placeholder="Balcony, facing the stage" />
        </div>
        <div>
          <label htmlFor={ids.room} className="mb-1 block text-sm">Room it watches</label>
          <select id={ids.room} required value={room} onChange={(e) => setRoom(e.target.value)} className={`${inputCls} w-full`}>
            <option value="">Choose a room</option>
            {(rooms.data ?? []).map((r) => <option key={r.locationId} value={r.locationId}>{r.name}</option>)}
          </select>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm">Where the picture comes from</legend>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-1.5"><input type="radio" name="src" checked={source === "url"} onChange={() => setSource("url")} /> A camera address (RTSP)</label>
            <label className="flex items-center gap-1.5"><input type="radio" name="src" checked={source === "unifi"} onChange={() => setSource("unifi")} /> UniFi Protect</label>
          </div>
        </fieldset>
        {source === "url" ? (
          <div>
            <label htmlFor={ids.url} className="mb-1 block text-sm">Address</label>
            <input id={ids.url} type="text" autoComplete="off" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} required={!camera?.hasSourceUrl} className={`${inputCls} w-full font-mono text-xs`} placeholder={camera?.hasSourceUrl ? "Saved. Type a new address to replace it." : "rtsp://user:password@192.168.1.50:554/stream1"} aria-describedby={`${ids.url}-h`} />
            <p id={`${ids.url}-h`} className="mt-1 text-xs text-slate-600 dark:text-slate-300">Most IP cameras give an RTSP address (check the camera&apos;s manual for its path). A web address that returns a still JPEG also works. It is stored encrypted and never shown again.</p>
          </div>
        ) : (
          <div>
            <label htmlFor={ids.unifi} className="mb-1 block text-sm">UniFi Protect camera</label>
            <select id={ids.unifi} value={unifiId} onChange={(e) => setUnifiId(e.target.value)} required className={`${inputCls} w-full`}>
              <option value="">Choose a camera</option>
              {(unifi.data?.cameras ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.model ? ` (${c.model})` : ""}{c.online ? "" : " - offline"}</option>)}
            </select>
            {unifi.data && !unifi.data.enabled ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">UniFi Protect is switched off. Turn on &quot;Read UniFi Protect cameras&quot; in the UniFi settings to list them.</p> : null}
            {unifi.data?.error ? <p className="mt-1 text-xs text-red-700 dark:text-red-300">{unifi.data.error}</p> : null}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={ids.every} className="mb-1 block text-sm">Read every (seconds)</label>
            <input id={ids.every} type="number" min={15} max={3600} value={every} onChange={(e) => setEvery(Number(e.target.value))} className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.conf} className="mb-1 block text-sm">Count a person at {Math.round(conf * 100)}% sure</label>
            <input id={ids.conf} type="range" min={0.1} max={0.95} step={0.05} value={conf} onChange={(e) => setConf(Number(e.target.value))} className="w-full" />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Read this camera</label>

        <fieldset>
          <legend className="mb-1 text-sm">Zone (optional)</legend>
          {camera?.hasPicture ? (
            <>
              <p className="mb-1 text-xs text-slate-600 dark:text-slate-300">Click the corners of the area to count (the seats), leaving out the stage and doors. Only people whose feet are inside are counted.</p>
              <div className="relative cursor-crosshair overflow-hidden rounded-sm bg-black">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/attendance/cameras/${camera.id}/picture?t=${encodeURIComponent(camera.lastReadAt ?? "")}`} alt="" className="block h-auto w-full" draggable={false} />
                <svg
                  viewBox="0 0 1 1"
                  preserveAspectRatio="none"
                  className="absolute inset-0 h-full w-full"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setPts((p) => [...p, { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }].slice(0, 40));
                  }}
                >
                  {pts.length >= 3 ? <polygon points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="#2563eb" fillOpacity={0.2} stroke="#60a5fa" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : <polyline points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#60a5fa" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
                </svg>
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs">
                <button type="button" onClick={() => setPts((p) => p.slice(0, -1))} disabled={pts.length === 0} className={quietBtn}><Undo2 className="h-3.5 w-3.5" aria-hidden /> Remove last point</button>
                <button type="button" onClick={() => { setPts([]); setZone(null); }} disabled={pts.length === 0 && !zone} className={quietBtn}>Clear the zone</button>
                <span>{pts.length >= 3 ? `${pts.length} points` : pts.length ? "Needs at least 3 points" : "Whole picture"}</span>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-600 dark:text-slate-300">Save the camera, press its refresh button to take a first picture, then edit it to draw the zone on that picture.</p>
          )}
        </fieldset>
        {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietBtn}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryBtn}>{camera ? "Save" : "Add camera"}</button>
        </div>
      </form>
    </Modal>
  );
}
