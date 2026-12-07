"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ImageUp, Map as MapIcon, Plus, Trash2 } from "lucide-react";
import { nudgePlacement, type SignageFloor, type SignageFloorPlan, type SignageFloorPlacement, type SignageScreen } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { ErrorLine, Forbidden, btnCls, dangerCls, inputCls, primaryCls, useSignagePerms } from "../signage-ui";

type Status = "ok" | "warning" | "problem" | "offline" | "none";

/** How one screen looks on the plan: red when it is not doing what is scheduled (or has a critical problem), amber for a warning. */
function statusOf(s: SignageScreen): Status {
  if (!s.device) return "none";
  const issues = s.check?.issues ?? [];
  if (issues.some((i) => i.severity === "critical")) return "problem";
  if (!s.device.online) return "offline";
  if (issues.length) return "warning";
  return "ok";
}

const STATUS_CLS: Record<Status, string> = {
  ok: "border-emerald-700 bg-emerald-100 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-200",
  warning: "border-amber-700 bg-amber-100 text-amber-900 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-200",
  problem: "border-rose-700 bg-rose-100 text-rose-900 ring-2 ring-rose-600 dark:border-rose-400 dark:bg-rose-950 dark:text-rose-200",
  offline: "border-slate-600 bg-slate-200 text-slate-800 dark:border-slate-400 dark:bg-slate-800 dark:text-slate-100",
  none: "border-slate-500 border-dashed bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-200",
};
const STATUS_TEXT: Record<Status, string> = { ok: "all well", warning: "has a warning", problem: "NOT doing what is scheduled", offline: "its Pi is not answering", none: "no Pi yet" };

/** Where every screen is, building by building and floor by floor. Drag a screen onto the picture, or select it and use the arrow keys. */
export default function SignageFloorPlanPage() {
  const perms = useSignagePerms();
  const [plan, setPlan] = useState<SignageFloorPlan | null>(null);
  const [screens, setScreens] = useState<SignageScreen[]>([]);
  const [forbidden, setForbidden] = useState(false);
  const [buildingId, setBuildingId] = useState<string | null>(null);
  const [floorId, setFloorId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [local, setLocal] = useState<SignageFloorPlacement[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const canvas = useRef<HTMLDivElement>(null);
  const dragging = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localRef = useRef<SignageFloorPlacement[] | null>(null);

  const loadPlan = async () => {
    const r = await fetch("/api/signage/floorplan", { credentials: "same-origin", cache: "no-store" });
    if (r.status === 403) return setForbidden(true);
    if (r.ok) setPlan((await r.json()) as SignageFloorPlan);
  };
  const loadScreens = async () => {
    const r = await fetch("/api/signage/screens", { credentials: "same-origin", cache: "no-store" });
    if (r.ok) setScreens((await r.json()) as SignageScreen[]);
  };
  useEffect(() => {
    void loadPlan();
  }, []);
  usePoll(loadScreens, 30_000);

  const building = plan?.buildings.find((b) => b.id === buildingId) ?? plan?.buildings[0] ?? null;
  const floor: SignageFloor | null = building?.floors.find((f) => f.id === floorId) ?? building?.floors[0] ?? null;
  // What is placed here: the layout being dragged, else the saved one.
  const placements = local ?? floor?.placements ?? [];
  useEffect(() => {
    localRef.current = null;
    setLocal(null);
    setSelected(null);
  }, [floor?.id]);

  const byId = useMemo(() => new Map(screens.map((s) => [s.id, s])), [screens]);
  const placedAnywhere = useMemo(() => new Set((plan?.buildings ?? []).flatMap((b) => b.floors.flatMap((f) => f.placements.map((p) => p.screenId)))), [plan]);
  const unplaced = screens.filter((s) => !placedAnywhere.has(s.id) && !placements.some((p) => p.screenId === s.id));
  const problems = placements.filter((p) => { const s = byId.get(p.screenId); return s && statusOf(s) === "problem"; }).length;

  async function run(fn: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      await loadPlan();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function save(next: SignageFloorPlacement[]) {
    if (!floor) return;
    await run(async () => {
      await sendJson(`/api/signage/floorplan/floors/${floor.id}/screens`, "PUT", { placements: next });
      localRef.current = null;
      setLocal(null);
    });
  }
  function change(next: SignageFloorPlacement[], delay: number) {
    localRef.current = next;
    setLocal(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(next), delay);
  }

  function pointAt(e: { clientX: number; clientY: number }) {
    const r = canvas.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  const move = (id: string, pt: { x: number; y: number }, delay: number) => change(placements.some((p) => p.screenId === id) ? placements.map((p) => (p.screenId === id ? { ...p, ...pt } : p)) : [...placements, { screenId: id, ...pt }], delay);

  function onKey(e: React.KeyboardEvent, p: SignageFloorPlacement) {
    if (!perms.write) return;
    const d: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (d[e.key]) {
      e.preventDefault();
      move(p.screenId, nudgePlacement(p, d[e.key]![0], d[e.key]![1], e.shiftKey ? 0.05 : 0.01), 600);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      change(placements.filter((x) => x.screenId !== p.screenId), 0);
    }
  }

  async function upload(file: File) {
    if (!floor) return;
    const body = new FormData();
    body.append("file", file);
    await run(async () => {
      const r = await fetch(`/api/signage/floorplan/floors/${floor.id}/image`, { method: "POST", body, credentials: "same-origin" });
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? `Upload failed (${r.status})`);
    });
  }

  if (forbidden) return <Forbidden />;
  const ratio = floor?.imageWidth && floor.imageHeight ? `${floor.imageWidth} / ${floor.imageHeight}` : "16 / 9";

  return (
    <div className="space-y-5">
      <div>
        <PageTitle icon={MapIcon}>Floor plan</PageTitle>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {problems ? `${problems} screen${problems === 1 ? "" : "s"} on this floor ${problems === 1 ? "is" : "are"} not doing what is scheduled.` : "Where each screen hangs, and which ones need a look."}
        </p>
      </div>
      <ErrorLine text={err} />

      {plan && plan.buildings.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">No buildings yet.{perms.write ? " Add one below to start." : ""}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        {plan?.buildings.map((b) => (
          <button key={b.id} type="button" aria-pressed={b.id === building?.id} className={`${btnCls} ${b.id === building?.id ? "border-brand-600 text-brand-700 dark:text-brand-300" : ""}`} onClick={() => { setBuildingId(b.id); setFloorId(null); }}>
            {b.name}
          </button>
        ))}
        {perms.write ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const n = newName.trim(); if (n) void run(async () => { const b = (await sendJson<{ id: string }>("/api/signage/floorplan/buildings", "POST", { name: n })); setBuildingId(b.id); setFloorId(null); setNewName(""); }); }}>
            <label className="sr-only" htmlFor="fp-new">Name for a new building</label>
            <input id="fp-new" className={`${inputCls} w-44`} value={newName} maxLength={120} placeholder="New building" onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className={btnCls} disabled={!newName.trim()}><Plus className="h-4 w-4" aria-hidden /> Add building</button>
          </form>
        ) : null}
      </div>

      {building ? (
        <div className="flex flex-wrap items-center gap-2">
          {building.floors.map((f) => (
            <button key={f.id} type="button" aria-pressed={f.id === floor?.id} className={`${btnCls} ${f.id === floor?.id ? "border-brand-600 text-brand-700 dark:text-brand-300" : ""}`} onClick={() => setFloorId(f.id)}>
              {f.name}
            </button>
          ))}
          {perms.write ? (
            <>
              <button type="button" className={btnCls} onClick={() => { const n = window.prompt(`Name of the new floor in ${building.name}`, building.floors.length ? "" : "Main floor")?.trim(); if (n) void run(async () => { const f = await sendJson<{ id: string }>("/api/signage/floorplan/floors", "POST", { buildingId: building.id, name: n }); setFloorId(f.id); }); }}>
                <Plus className="h-4 w-4" aria-hidden /> Add floor
              </button>
              <button type="button" className={btnCls} onClick={() => { const n = window.prompt("New name for the building", building.name)?.trim(); if (n) void run(() => sendJson(`/api/signage/floorplan/buildings/${building.id}`, "PATCH", { name: n })); }}>
                Rename building
              </button>
              <button type="button" className={dangerCls} aria-label={`Delete building ${building.name}`} onClick={() => { if (window.confirm(`Delete ${building.name}, its floors and their pictures? The screens stay.`)) void run(() => sendJson(`/api/signage/floorplan/buildings/${building.id}`, "DELETE")); }}>
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {floor ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
          <div className="space-y-2">
            {perms.write ? (
              <div className="flex flex-wrap items-center gap-2">
                <label className={`${btnCls} cursor-pointer`}>
                  <ImageUp className="h-4 w-4" aria-hidden /> {floor.hasImage ? "Replace picture" : "Upload a picture of the floor"}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
                </label>
                {floor.hasImage ? <button type="button" className={btnCls} onClick={() => void run(() => sendJson(`/api/signage/floorplan/floors/${floor.id}/image`, "DELETE"))}>Remove picture</button> : null}
                <button type="button" className={btnCls} onClick={() => { const n = window.prompt("New name for the floor", floor.name)?.trim(); if (n) void run(() => sendJson(`/api/signage/floorplan/floors/${floor.id}`, "PATCH", { name: n })); }}>Rename floor</button>
                <button type="button" className={dangerCls} aria-label={`Delete floor ${floor.name}`} onClick={() => { if (window.confirm(`Delete ${floor.name} and its picture? The screens stay.`)) void run(() => sendJson(`/api/signage/floorplan/floors/${floor.id}`, "DELETE")); }}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ) : null}
            <div
              ref={canvas}
              className="relative w-full overflow-hidden rounded-md border border-slate-300 bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
              style={{ aspectRatio: ratio }}
              onPointerMove={(e) => { if (dragging.current && perms.write) { const pt = pointAt(e); localRef.current = placements.map((p) => (p.screenId === dragging.current ? { ...p, ...pt } : p)); setLocal(localRef.current); } }}
              onPointerUp={() => { if (dragging.current) { dragging.current = null; if (localRef.current) void save(localRef.current); } }}
            >
              {floor.hasImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/signage/floorplan/floors/${floor.id}/image?v=${floor.imageVersion}`} alt={`Plan of ${floor.name}`} className="absolute inset-0 h-full w-full select-none object-contain" draggable={false} />
              ) : (
                <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-slate-500 dark:text-slate-400">No picture for this floor yet. Screens can still be placed on the blank sheet.</p>
              )}
              {placements.map((p) => {
                const s = byId.get(p.screenId);
                if (!s) return null;
                const st = statusOf(s);
                return (
                  <button
                    key={p.screenId}
                    type="button"
                    aria-pressed={selected === p.screenId}
                    aria-label={`${s.name}, ${STATUS_TEXT[st]}${perms.write ? ". Arrow keys move it, Delete takes it off the floor" : ""}`}
                    title={`${s.name}: ${STATUS_TEXT[st]}${s.check?.issues.length ? ` (${s.check.issues.map((i) => i.message).join("; ")})` : ""}`}
                    className={`absolute flex min-h-[24px] max-w-[9rem] -translate-x-1/2 -translate-y-1/2 touch-none items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${STATUS_CLS[st]} ${selected === p.screenId ? "outline outline-2 outline-offset-2 outline-brand-600" : ""} ${perms.write ? "cursor-grab" : ""}`}
                    style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
                    onClick={() => setSelected(p.screenId)}
                    onKeyDown={(e) => onKey(e, p)}
                    onPointerDown={(e) => { setSelected(p.screenId); if (perms.write) { dragging.current = p.screenId; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } }}
                  >
                    <span className="truncate">{s.name}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Red: not doing what is scheduled. Amber: a warning. Gray: its Pi is not answering. Green: all well.
              {perms.write ? " Drag a screen, or focus it and use the arrow keys (Shift for bigger steps)." : ""}
            </p>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Screens not on a floor</h2>
            {unplaced.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">Every screen is placed.</p> : null}
            <ul className="space-y-1">
              {unplaced.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 rounded border border-slate-300 px-2 py-1 text-sm dark:border-slate-800">
                  <span className="truncate">{s.name}</span>
                  {perms.write ? (
                    <button type="button" className={btnCls} aria-label={`Place ${s.name} on ${floor.name}`} onClick={() => { move(s.id, { x: 0.5, y: 0.5 }, 0); setSelected(s.id); }}>
                      Place
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : building ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">{building.name} has no floors yet.</p>
      ) : null}
      {!perms.write ? <p className="text-xs text-slate-500 dark:text-slate-400">Moderators arrange the plan; you can see how each screen is doing. <Link href="/signage" className="underline hover:no-underline">Back to the screens</Link></p> : null}
    </div>
  );
}
