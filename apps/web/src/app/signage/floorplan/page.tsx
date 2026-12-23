"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ImageUp, Map as MapIcon, Pencil, Plus, Trash2 } from "lucide-react";
import { freePlacement, nudgePlacement, type SignageFloor, type SignageFloorPlan, type SignageFloorPlacement, type SignageScreen } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { CalendarContextMenu, type CalendarMenu } from "../schedules/schedule-calendar";
import { ErrorLine, Forbidden, btnCls, useSignagePerms } from "../signage-ui";

type Status = "ok" | "idle" | "warning" | "offschedule" | "problem" | "offline" | "none";

/**
 * How one screen looks on the plan: red for a critical problem or a Pi that does not answer, orange stripes when it plays something other than what is
 * scheduled, yellow for a warning, green when it is playing and all is well, and plain when
 * all is well but nothing is playing right now.
 */
function statusOf(s: SignageScreen): Status {
  if (!s.device) return "none";
  const issues = s.check?.issues ?? [];
  if (issues.some((i) => i.severity === "critical" && i.code === "check_wrong_content")) return "offschedule";
  if (issues.some((i) => i.severity === "critical")) return "problem";
  if (!s.device.online) return "offline";
  if (issues.length) return "warning";
  return s.now ? "ok" : "idle";
}

const STATUS_CLS: Record<Status, string> = {
  ok: "border-emerald-700 bg-emerald-100 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-200",
  idle: "border-slate-500 bg-white text-slate-800 dark:border-slate-400 dark:bg-slate-900 dark:text-slate-100",
  warning: "border-yellow-700 bg-yellow-100 text-yellow-900 dark:border-yellow-500 dark:bg-yellow-950 dark:text-yellow-200",
  offschedule:
    "border-orange-700 text-orange-950 bg-[repeating-linear-gradient(45deg,#fed7aa,#fed7aa_6px,#fdba74_6px,#fdba74_12px)] dark:border-orange-400 dark:text-orange-50 dark:bg-[repeating-linear-gradient(45deg,#431407,#431407_6px,#7c2d12_6px,#7c2d12_12px)]",
  problem: "border-rose-700 bg-rose-100 text-rose-900 ring-2 ring-rose-600 dark:border-rose-400 dark:bg-rose-950 dark:text-rose-200",
  offline: "border-rose-700 bg-rose-100 text-rose-900 ring-2 ring-rose-600 dark:border-rose-400 dark:bg-rose-950 dark:text-rose-200",
  none: "border-slate-500 border-dashed bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-200",
};
const STATUS_TEXT: Record<Status, string> = {
  ok: "playing, all well",
  idle: "nothing playing, all well",
  warning: "has a warning",
  offschedule: "playing something other than what is scheduled",
  problem: "has a problem",
  offline: "its Pi is not answering",
  none: "no Pi yet",
};

interface PlaceItem {
  id: string;
  name: string;
}

/**
 * One part of the breadcrumb ("Main building" or "Main floor"). Click it (or hover, with a mouse) to open a list of what there is,
 * with the selected one marked; the header has the name of the kind on the left and "+ Add" on the right, and each row has an
 * edit and a delete button. Escape closes it and returns focus; a click elsewhere closes it.
 */
function PlaceMenu({ kind, noun, current, emptyText, items, selectedId, canWrite, onSelect, onAdd, onRename, onDelete }: {
  kind: string;
  noun: string;
  current: string | null;
  emptyText: string;
  items: PlaceItem[];
  selectedId: string | null;
  canWrite: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string, name: string) => void;
}) {
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const open = pinned || hover;
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return;
      setPinned(false);
      setHover(false);
    };
    document.addEventListener("mousedown", away, true);
    return () => document.removeEventListener("mousedown", away, true);
  }, [open]);

  const close = () => { setPinned(false); setHover(false); };
  const itemBtn = "inline-flex h-7 w-7 items-center justify-center rounded-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800";

  return (
    <div
      ref={box}
      className="relative"
      onMouseEnter={(e) => { if (leave.current) clearTimeout(leave.current); if ((e.nativeEvent as PointerEvent).pointerType !== "touch") setHover(true); }}
      onMouseLeave={() => { if (leave.current) clearTimeout(leave.current); leave.current = setTimeout(() => setHover(false), 250); }}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); close(); trigger.current?.focus(); } }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${kind}: ${current ?? emptyText}. ${open ? "Close" : "Open"} the list`}
        className={`${btnCls} text-base font-semibold ${open ? "border-brand-600" : ""}`}
        onClick={() => setPinned((v) => !v)}
      >
        <span className="max-w-[16rem] truncate">{current ?? emptyText}</span>
        <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
      </button>
      {open ? (
        <div id={id} role="group" aria-label={`${kind}s`} className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[85vw] rounded-md border border-slate-300 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{kind}s</h2>
            {canWrite ? (
              <button type="button" className={`${btnCls} whitespace-nowrap`} onClick={() => { close(); onAdd(); }}>
                <Plus className="h-4 w-4" aria-hidden /> Add {noun}
              </button>
            ) : null}
          </div>
          {items.length === 0 ? <p className="px-3 py-3 text-sm text-slate-600 dark:text-slate-300">No {noun}s yet.</p> : null}
          <ul className="max-h-72 overflow-y-auto py-1">
            {items.map((it) => (
              <li key={it.id} className="flex items-center gap-1 px-1.5">
                <button
                  type="button"
                  aria-current={it.id === selectedId ? "true" : undefined}
                  className={`min-h-[32px] flex-1 truncate rounded-sm px-2 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${it.id === selectedId ? "font-semibold text-brand-700 dark:text-brand-300" : "text-slate-800 dark:text-slate-100"}`}
                  onClick={() => { close(); onSelect(it.id); }}
                >
                  {it.name}
                  {it.id === selectedId ? <span className="sr-only"> (selected)</span> : null}
                </button>
                {canWrite ? (
                  <>
                    <button type="button" className={itemBtn} aria-label={`Rename ${noun} ${it.name}`} title="Rename" onClick={() => { close(); onRename(it.id, it.name); }}>
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button type="button" className={`${itemBtn} text-rose-700 dark:text-rose-300`} aria-label={`Delete ${noun} ${it.name}`} title="Delete" onClick={() => { close(); onDelete(it.id, it.name); }}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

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
  const [menu, setMenu] = useState<CalendarMenu | null>(null);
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
  const problems = placements.filter((p) => { const s = byId.get(p.screenId); return s && (statusOf(s) === "problem" || statusOf(s) === "offschedule"); }).length;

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

      {plan && plan.buildings.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">No buildings yet.{perms.write ? " Use the building menu below to add one." : ""}</p> : null}

      <nav aria-label="Building and floor" className="flex flex-wrap items-center justify-between gap-2">
        <ol className="flex flex-wrap items-center gap-2">
          <li>
            <PlaceMenu
              kind="Building"
              noun="building"
              current={building?.name ?? null}
              emptyText="No building"
              items={(plan?.buildings ?? []).map((x) => ({ id: x.id, name: x.name }))}
              selectedId={building?.id ?? null}
              canWrite={perms.write}
              onSelect={(id) => { setBuildingId(id); setFloorId(null); }}
              onAdd={() => { const n = window.prompt("Name of the new building")?.trim(); if (n) void run(async () => { const x = await sendJson<{ id: string }>("/api/signage/floorplan/buildings", "POST", { name: n }); setBuildingId(x.id); setFloorId(null); }); }}
              onRename={(id, name) => { const n = window.prompt("New name for the building", name)?.trim(); if (n) void run(() => sendJson(`/api/signage/floorplan/buildings/${id}`, "PATCH", { name: n })); }}
              onDelete={(id, name) => { if (window.confirm(`Delete ${name}, its floors and their pictures? The screens stay.`)) void run(() => sendJson(`/api/signage/floorplan/buildings/${id}`, "DELETE")); }}
            />
          </li>
          {building ? (
            <>
              <li aria-hidden className="text-slate-400 dark:text-slate-500">/</li>
              <li>
                <PlaceMenu
                  kind="Floor"
                  noun="floor"
                  current={floor?.name ?? null}
                  emptyText="No floors yet"
                  items={building.floors.map((x) => ({ id: x.id, name: x.name }))}
                  selectedId={floor?.id ?? null}
                  canWrite={perms.write}
                  onSelect={(id) => setFloorId(id)}
                  onAdd={() => { const n = window.prompt(`Name of the new floor in ${building.name}`, building.floors.length ? "" : "Main floor")?.trim(); if (n) void run(async () => { const x = await sendJson<{ id: string }>("/api/signage/floorplan/floors", "POST", { buildingId: building.id, name: n }); setFloorId(x.id); }); }}
                  onRename={(id, name) => { const n = window.prompt("New name for the floor", name)?.trim(); if (n) void run(() => sendJson(`/api/signage/floorplan/floors/${id}`, "PATCH", { name: n })); }}
                  onDelete={(id, name) => { if (window.confirm(`Delete ${name} and its picture? The screens stay.`)) void run(() => sendJson(`/api/signage/floorplan/floors/${id}`, "DELETE")); }}
                />
              </li>
            </>
          ) : null}
        </ol>
        {floor && perms.write ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className={`${btnCls} cursor-pointer`}>
              <ImageUp className="h-4 w-4" aria-hidden /> {floor.hasImage ? "Replace picture" : "Upload a picture of the floor"}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
            </label>
            {floor.hasImage ? <button type="button" className={btnCls} onClick={() => void run(() => sendJson(`/api/signage/floorplan/floors/${floor.id}/image`, "DELETE"))}>Remove picture</button> : null}
          </div>
        ) : null}
      </nav>

      {floor ? (
        <div className="space-y-4">
          <div className="space-y-2">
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
                <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-slate-600 dark:text-slate-400">No picture for this floor yet. Screens can still be placed on the blank sheet.</p>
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
                    className={`absolute flex min-h-[24px] max-w-36 -translate-x-1/2 -translate-y-1/2 touch-none items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs font-medium ${STATUS_CLS[st]} ${selected === p.screenId ? "outline-solid outline-2 outline-offset-2 outline-brand-600" : ""} ${perms.write ? "cursor-grab" : ""}`}
                    style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
                    onClick={() => setSelected(p.screenId)}
                    onKeyDown={(e) => onKey(e, p)}
                    onContextMenu={
                      perms.write
                        ? (e) => {
                            e.preventDefault();
                            setSelected(p.screenId);
                            setMenu({
                              x: e.clientX,
                              y: e.clientY,
                              title: s.name,
                              items: [{ label: "Remove from this floor", run: () => change(placements.filter((x) => x.screenId !== p.screenId), 0) }, { label: "Cancel", run: () => undefined }],
                            });
                          }
                        : undefined
                    }
                    onPointerDown={(e) => { setSelected(p.screenId); if (perms.write && e.button === 0) { dragging.current = p.screenId; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } }}
                  >
                    <span className="truncate">{s.name}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Green: playing and all well. Orange stripes: playing something other than what is scheduled. Red: a problem, or its Pi is not answering. Yellow: a warning. White: all well, nothing playing right now.
              {perms.write ? " Drag a screen, or focus it and use the arrow keys (Shift for bigger steps). Right-click a screen, or press Delete, to take it off this floor." : ""}
            </p>
          </div>

          <section aria-labelledby="unplaced-title" className="space-y-2 rounded-lg border border-slate-300 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <h2 id="unplaced-title" className="text-sm font-semibold text-slate-800 dark:text-slate-100">Screens not on a floor</h2>
            {unplaced.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">Every screen is placed.</p> : null}
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {unplaced.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 rounded-sm border border-slate-300 px-2 py-1 text-sm dark:border-slate-800">
                  <span className="truncate">{s.name}</span>
                  {perms.write ? (
                    <button type="button" className={btnCls} aria-label={`Place ${s.name} on ${floor.name}`} onClick={() => { move(s.id, freePlacement(placements), 0); setSelected(s.id); }}>
                      Place
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
      {menu ? <CalendarContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
      {!perms.write ? <p className="text-xs text-slate-500 dark:text-slate-400">Moderators arrange the plan; you can see how each screen is doing. <Link href="/signage" className="underline hover:no-underline">Back to the screens</Link></p> : null}
    </div>
  );
}
