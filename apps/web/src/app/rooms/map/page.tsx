"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import Link from "next/link";
import { Map as MapIcon } from "lucide-react";
import { MAP_MAX_FT, PERMISSIONS, groupLocations, type Location, type RoomMap } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, useRooms, useViewer } from "@/components/assets-ui";
import { useToasts, ToastStack } from "../../monitoring/network-cisco/cisco-ui";

const SNAP = 1;
const clamp = (v: number, min = 0) => Math.round(Math.min(MAP_MAX_FT, Math.max(min, v)) / SNAP) * SNAP;
const tidy = (m: RoomMap): RoomMap => ({ x: clamp(m.x), y: clamp(m.y), width: clamp(m.width, 2), depth: clamp(m.depth, 2) });

const FIELDS: { key: keyof RoomMap; label: string }[] = [
  { key: "x", label: "From the left (ft)" },
  { key: "y", label: "From the top (ft)" },
  { key: "width", label: "Width (ft)" },
  { key: "depth", label: "Depth (ft)" },
];

/** Where each room sits on its building's plan, for the Blueprint home look (docs/dashboard-themes.md). */
export default function RoomMapPage() {
  const me = useViewer();
  const [rooms, reload] = useRooms();
  const [building, setBuilding] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, RoomMap | null>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { toasts, show, dismiss } = useToasts();
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; resize: boolean; from: { x: number; y: number }; start: RoomMap; sheet: { width: number; depth: number } } | null>(null);
  const admin = can(me, PERMISSIONS.LOCATIONS_ADMIN);

  const groups = groupLocations(rooms ?? []);
  const current = building ?? groups[0]?.building ?? "";
  const list = groups.find((g) => g.building === current)?.rooms ?? [];
  const mapOf = (r: Location): RoomMap | null => (r.id in draft ? draft[r.id]! : r.map);
  const placed = list.filter((r) => mapOf(r) !== null);
  const unplaced = list.filter((r) => mapOf(r) === null);
  const room = placed.find((r) => r.id === selected) ?? null;
  const dirty = Object.keys(draft).length;

  // The sheet covers the rooms with space to drag into. It keeps its size while a drag is under way, or the pointer
  // would no longer be over the same spot of the plan.
  const fits = {
    width: Math.max(150, ...placed.map((r) => mapOf(r)!.x + mapOf(r)!.width + 30)),
    depth: Math.max(80, ...placed.map((r) => mapOf(r)!.y + mapOf(r)!.depth + 20)),
  };
  const { width, depth } = drag.current?.sheet ?? fits;

  useEffect(() => {
    if (dirty === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (id: string, map: RoomMap | null) => setDraft((d) => ({ ...d, [id]: map && tidy(map) }));

  const feet = (e: PointerEvent) => {
    const matrix = svg.current!.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    return { x: p.x, y: p.y };
  };

  const down = (e: PointerEvent, r: Location, resize: boolean) => {
    e.stopPropagation();
    setSelected(r.id);
    svg.current?.setPointerCapture(e.pointerId);
    drag.current = { id: r.id, resize, from: feet(e), start: mapOf(r)!, sheet: { width, depth } };
  };

  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const now = feet(e);
    const dx = now.x - d.from.x;
    const dy = now.y - d.from.y;
    if (Math.abs(dx) < SNAP / 2 && Math.abs(dy) < SNAP / 2) return;
    set(d.id, d.resize ? { ...d.start, width: d.start.width + dx, depth: d.start.depth + dy } : { ...d.start, x: d.start.x + dx, y: d.start.y + dy });
  };

  const keys = (e: KeyboardEvent, r: Location) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const m = mapOf(r)!;
    const [dx, dy] = step as [number, number];
    set(r.id, e.shiftKey ? { ...m, width: m.width + dx, depth: m.depth + dy } : { ...m, x: m.x + dx, y: m.y + dy });
  };

  const add = (r: Location) => {
    const bottom = Math.max(0, ...placed.map((p) => mapOf(p)!.y + mapOf(p)!.depth));
    set(r.id, { x: 10, y: placed.length === 0 ? 10 : bottom + 5, width: 30, depth: 20 });
    setSelected(r.id);
  };

  const save = async () => {
    setSaving(true);
    let failed = 0;
    for (const [id, map] of Object.entries(draft)) {
      const res = await fetch(`/api/locations/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ map }) }).catch(() => null);
      if (res?.ok) setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== id || d[k] !== map)));
      else failed++;
    }
    await reload();
    setSaving(false);
    show(failed === 0, failed === 0 ? "Saved the plan." : `${failed} ${failed === 1 ? "room was" : "rooms were"} not saved. Try again.`);
  };

  const button = "rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-500 dark:border-slate-700 dark:hover:bg-slate-800 dark:disabled:text-slate-400";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle icon={MapIcon}>Building plan</PageTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/rooms" className="text-sm text-brand-600 hover:underline dark:text-brand-400">
            All rooms
          </Link>
          {admin ? (
            <>
              <button type="button" className={button} disabled={dirty === 0 || saving} onClick={() => setDraft({})}>
                Discard changes
              </button>
              <button type="button" onClick={() => void save()} disabled={dirty === 0 || saving} className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-600">
                {saving ? "Saving…" : "Save the plan"}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {me && !admin ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">Only people who can edit rooms can arrange the plan.</p>
      ) : rooms === null ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : rooms.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">Add some rooms first, then arrange them here.</p>
      ) : (
        <>
          <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-400">
            Drag a room to move it, and drag its bottom right corner to size it. With the keyboard, Tab to a room, move it with the arrow keys and size it with Shift and the arrow keys. Each
            building has its own sheet.
          </p>
          {groups.length > 1 ? (
            <div>
              <label htmlFor="map-building" className="mr-2 text-sm font-medium">
                Building
              </label>
              <select id="map-building" value={current} onChange={(e) => { setBuilding(e.target.value); setSelected(null); }} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900">
                {groups.map((g) => (
                  <option key={g.building} value={g.building}>
                    {g.building || "No building"}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-md border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900">
            <svg ref={svg} viewBox={`0 0 ${width} ${depth}`} className="block w-full min-w-[34rem] touch-none select-none" style={{ fontSize: width / 70 }} onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} role="group" aria-label="Rooms on the plan">
              {placed.map((r) => {
                const m = mapOf(r)!;
                const on = r.id === selected;
                const grip = width / 60;
                return (
                  <g key={r.id} tabIndex={0} role="button" aria-label={`${r.name}: ${m.width} by ${m.depth} feet, ${m.x} from the left, ${m.y} from the top`} aria-pressed={on} onFocus={() => setSelected(r.id)} onKeyDown={(e) => keys(e, r)} className="cursor-move focus:outline-none">
                    <rect x={m.x} y={m.y} width={m.width} height={m.depth} onPointerDown={(e) => down(e, r, false)} vectorEffect="non-scaling-stroke" className={on ? "fill-brand-100 stroke-brand-600 stroke-[3px] dark:fill-slate-700 dark:stroke-brand-400" : "fill-slate-100 stroke-slate-500 dark:fill-slate-800 dark:stroke-slate-400"} />
                    <text x={m.x + m.width / 2} y={m.y + m.depth / 2} textAnchor="middle" dominantBaseline="middle" className="pointer-events-none fill-slate-900 dark:fill-slate-100">
                      {r.name}
                    </text>
                    <rect x={m.x + m.width - grip} y={m.y + m.depth - grip} width={grip} height={grip} onPointerDown={(e) => down(e, r, true)} className="cursor-nwse-resize fill-slate-500 dark:fill-slate-400" />
                  </g>
                );
              })}
            </svg>
          </div>

          {room ? (
            <fieldset className="flex flex-wrap items-end gap-3 rounded-md border border-slate-300 p-3 dark:border-slate-700">
              <legend className="px-1 text-sm font-medium">{room.name}</legend>
              {FIELDS.map((f) => (
                <label key={f.key} className="block text-sm">
                  <span className="block text-slate-600 dark:text-slate-400">{f.label}</span>
                  <input type="number" min={0} max={MAP_MAX_FT} value={mapOf(room)![f.key]} onChange={(e) => set(room.id, { ...mapOf(room)!, [f.key]: Number(e.target.value) })} className="w-28 rounded-md border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-900" />
                </label>
              ))}
              <button type="button" className={button} onClick={() => { set(room.id, null); setSelected(null); }}>
                Take off the plan
              </button>
            </fieldset>
          ) : null}

          {unplaced.length > 0 ? (
            <section aria-labelledby="map-unplaced">
              <h2 id="map-unplaced" className="mb-2 text-sm font-semibold">
                Not on the plan yet
              </h2>
              <ul className="flex flex-wrap gap-2">
                {unplaced.map((r) => (
                  <li key={r.id}>
                    <button type="button" className={button} onClick={() => add(r)}>
                      Add {r.name}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
