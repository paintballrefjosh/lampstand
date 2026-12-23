"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Armchair, Copy, Circle, Hexagon, ImageUp, Minus, Monitor, MousePointer2, Redo2, Rows3, Save, Spline, Square, SquareDashed, Table2, Theater, Trash2, Type, Undo2, User, ZoomIn, ZoomOut } from "lucide-react";
import {
  PLAN_MAX_BOXES,
  PLAN_MAX_OBJECTS,
  PLAN_OBJECT_DEFAULTS,
  PLAN_OBJECT_LABELS,
  normalizePlanObject,
  outlineProblem,
  type AttendancePlan,
  type CountBox,
  type PlanObject,
  type PlanObjectType,
  type PlanPoint,
} from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { inputCls } from "../../../monitoring/network-cisco/cisco-ui";
import { BoxShape, OBJECT_COLORS, PlanBackdrop, PlanObjectShape, drawOrder } from "../../plan-svg";
import { primaryBtn, quietBtn } from "../../attendance-ui";
import { absolutePoints, angleTo, boxHits, clamp, hits, isLine, keepInside, keepInsideOutline, moveBy, newId, resizeBox, resizeObject, round3, snap, withAbsolutePoints } from "./plan-math";

type Tool = "select" | "box" | PlanObjectType;
type Sel = { kind: "object" | "box"; id: string } | null;
interface Doc {
  objects: PlanObject[];
  boxes: CountBox[];
}
type Drag =
  | { mode: "move"; start: PlanPoint; orig: Doc; sel: NonNullable<Sel> }
  | { mode: "resize" | "rotate"; sel: NonNullable<Sel> }
  | { mode: "point"; sel: NonNullable<Sel>; index: number }
  | { mode: "corner"; index: number }
  | { mode: "create"; start: PlanPoint; tool: Tool };

const TOOL_ICONS: Record<string, typeof Square> = {
  select: MousePointer2,
  box: SquareDashed,
  rectangle: Square,
  ellipse: Circle,
  line: Minus,
  polyline: Spline,
  stage: Theater,
  booth: Monitor,
  table: Table2,
  chair: Armchair,
  "chair-row": Rows3,
  person: User,
  label: Type,
};
const BOX_COLORS = ["#2563eb", "#059669", "#d97706", "#db2777", "#7c3aed", "#0891b2"];

/**
 * The floor-plan editor: draw the room's objects (the same set Beacon's room plan has, plus tables and a tech booth), put the
 * count boxes where the counters will count, and lay it all over a picture of the room. Everything is in feet. Pointer
 * drawing is for speed; every property is also a number field and every object is in the list, so it works by keyboard.
 */
export function PlanEditor({ initial, onSaved }: { initial: AttendancePlan; onSaved: () => Promise<void> }) {
  const ids = { w: useId(), d: useId(), op: useId() };
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [plan, setPlan] = useState(initial);
  const [widthFt, setWidthFt] = useState(initial.widthFt);
  const [depthFt, setDepthFt] = useState(initial.depthFt);
  const [opacity, setOpacity] = useState(initial.imageOpacity);
  const [lockAspect, setLockAspect] = useState(initial.hasImage);
  const [doc, setDocRaw] = useState<Doc>({ objects: initial.objects, boxes: initial.boxes });
  // The room's walls when it is not a rectangle; `outlineDraft` holds the corners while they are being clicked in.
  const [outline, setOutline] = useState<PlanPoint[] | null>(initial.outline);
  const [outlineDraft, setOutlineDraft] = useState<PlanPoint[] | null>(null);
  const [editCorners, setEditCorners] = useState(false);
  const [corner, setCorner] = useState<number | null>(null);
  // Nothing may sit outside the walls: every change to the drawing is slid back inside the room (and inside its outline, when it has one).
  const fitDoc = (c: Doc, w: number, d: number, walls: PlanPoint[] | null = outline): Doc => ({
    objects: c.objects.map((o) => keepInsideOutline(keepInside(o, w, d), walls)),
    boxes: c.boxes.map((b) => keepInsideOutline(keepInside(b, w, d), walls)),
  });
  const setDoc = (next: Doc | ((c: Doc) => Doc)) => setDocRaw((c) => fitDoc(typeof next === "function" ? next(c) : next, widthFt, depthFt));
  const [saved, setSaved] = useState(() => JSON.stringify({ w: initial.widthFt, d: initial.depthFt, o: initial.imageOpacity, ol: initial.outline, objects: initial.objects, boxes: initial.boxes }));
  const [undo, setUndo] = useState<Doc[]>([]);
  const [redo, setRedo] = useState<Doc[]>([]);
  const [tool, setTool] = useState<Tool>("select");
  const [sel, setSel] = useState<Sel>(null);
  const [gridStep, setGridStep] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [draft, setDraft] = useState<PlanObject | CountBox | null>(null);
  const [polyPts, setPolyPts] = useState<PlanPoint[]>([]);
  const [hoverPt, setHoverPt] = useState<PlanPoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const drag = useRef<Drag | null>(null);

  const current = JSON.stringify({ w: widthFt, d: depthFt, o: opacity, ol: outline, objects: doc.objects, boxes: doc.boxes });
  const dirty = current !== saved;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const push = useCallback((before: Doc) => {
    setUndo((u) => [...u.slice(-49), before]);
    setRedo([]);
  }, []);
  const change = (next: Doc) => {
    push(doc);
    setDoc(next);
  };
  function doUndo() {
    const prev = undo[undo.length - 1];
    if (!prev) return;
    setUndo(undo.slice(0, -1));
    setRedo([...redo, doc]);
    setDoc(prev);
    setSel(null);
  }
  function doRedo() {
    const next = redo[redo.length - 1];
    if (!next) return;
    setRedo(redo.slice(0, -1));
    setUndo([...undo, doc]);
    setDoc(next);
    setSel(null);
  }

  const selectedObject = sel?.kind === "object" ? doc.objects.find((o) => o.id === sel.id) : undefined;
  const selectedBox = sel?.kind === "box" ? doc.boxes.find((b) => b.id === sel.id) : undefined;

  function pointOf(e: { clientX: number; clientY: number }): PlanPoint {
    const svg = svgRef.current!;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: p.x, y: p.y };
  }
  const sp = (p: PlanPoint): PlanPoint => ({ x: round3(clamp(snap(p.x, gridStep), 0, widthFt)), y: round3(clamp(snap(p.y, gridStep), 0, depthFt)) });

  const inRoom = (p: PlanPoint): PlanPoint => ({ x: clamp(p.x, 0, widthFt), y: clamp(p.y, 0, depthFt) });

  /** Make the clicked-in corners the room's walls, if they make a room. */
  function finishOutline() {
    const pts = outlineDraft ?? [];
    setHoverPt(null);
    if (pts.length < 3) {
      setMessage({ ok: false, text: "The walls need at least 3 corners. Click the corners of the room in order." });
      return;
    }
    const problem = outlineProblem(pts, widthFt, depthFt);
    if (problem) {
      setMessage({ ok: false, text: problem });
      return;
    }
    setOutline(pts);
    setOutlineDraft(null);
    setEditCorners(true);
    setCorner(null);
    setDocRaw((c) => fitDoc(c, widthFt, depthFt, pts));
    setMessage({ ok: true, text: "The walls are set. Drag a corner to adjust it; anything outside was moved in." });
  }
  function dropOutline() {
    setOutline(null);
    setEditCorners(false);
    setCorner(null);
  }
  function addCorner() {
    if (!outline) return;
    // Split the longest wall in two, then the new corner is dragged where it should be.
    let at = 0;
    let best = -1;
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length]!;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len > best) {
        best = len;
        at = i;
      }
    });
    const a = outline[at]!;
    const b = outline[(at + 1) % outline.length]!;
    const next = [...outline.slice(0, at + 1), { x: round3((a.x + b.x) / 2), y: round3((a.y + b.y) / 2) }, ...outline.slice(at + 1)];
    setOutline(next);
    setCorner(at + 1);
  }
  function removeCorner() {
    if (!outline || corner === null || outline.length <= 3) return;
    const next = outline.filter((_, i) => i !== corner);
    const problem = outlineProblem(next, widthFt, depthFt);
    if (problem) return setMessage({ ok: false, text: problem });
    setOutline(next);
    setCorner(null);
    setDocRaw((c) => fitDoc(c, widthFt, depthFt, next));
  }
  /** A room made smaller: the walls follow, never past the new width and depth. */
  const fitOutline = (w: number, d: number): PlanPoint[] | null => {
    if (!outline) return null;
    const next = outline.map((p) => ({ x: Math.min(p.x, w), y: Math.min(p.y, d) }));
    return outlineProblem(next, w, d) ? null : next;
  };
  function resizedRoom() {
    const walls = fitOutline(widthFt, depthFt);
    if (outline && !walls) {
      setOutline(null);
      setMessage({ ok: false, text: "The room's walls no longer fit the new size, so the room is a rectangle again. Draw them again if you need to." });
    } else if (walls) setOutline(walls);
    setDocRaw((c) => fitDoc(c, widthFt, depthFt, walls));
  }

  function nextBoxLabel(): string {
    let n = doc.boxes.length + 1;
    while (doc.boxes.some((b) => b.label.toLowerCase() === `section ${n}`)) n++;
    return `Section ${n}`;
  }

  function makeObject(type: PlanObjectType, at: PlanPoint, size?: { w: number; d: number }): PlanObject {
    const d = PLAN_OBJECT_DEFAULTS[type];
    const order = doc.objects.reduce((m, o) => Math.max(m, o.order), 0) + 1;
    return normalizePlanObject({
      id: newId(),
      type,
      name: type === "label" ? "Text" : "",
      x: at.x,
      y: at.y,
      widthFt: size?.w ?? d.widthFt,
      depthFt: size?.d ?? d.depthFt,
      rotationDeg: 0,
      locked: false,
      order,
      ...(type === "chair-row" ? { count: d.count, spacingFt: d.spacingFt } : {}),
    });
  }
  function makeBox(at: PlanPoint, size?: { w: number; d: number }): CountBox {
    return { id: newId(), label: nextBoxLabel(), x: at.x, y: at.y, widthFt: size?.w ?? 12, depthFt: size?.d ?? 10, color: BOX_COLORS[doc.boxes.length % BOX_COLORS.length], capacity: null };
  }

  function add(o: PlanObject | CountBox, kind: "object" | "box") {
    if (kind === "object" && doc.objects.length >= PLAN_MAX_OBJECTS) return setMessage({ ok: false, text: `A plan holds up to ${PLAN_MAX_OBJECTS} objects.` });
    if (kind === "box" && doc.boxes.length >= PLAN_MAX_BOXES) return setMessage({ ok: false, text: `A plan holds up to ${PLAN_MAX_BOXES} count boxes.` });
    change(kind === "object" ? { ...doc, objects: [...doc.objects, o as PlanObject] } : { ...doc, boxes: [...doc.boxes, o as CountBox] });
    setSel({ kind, id: o.id });
    setTool("select");
  }

  function finishPoly() {
    if (polyPts.length >= 2) add(withAbsolutePoints(makeObject("polyline", polyPts[0]!), polyPts), "object");
    setPolyPts([]);
    setHoverPt(null);
    if (polyPts.length < 2) setTool("select");
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (e.button !== 0) return;
    const target = e.target as Element;
    const handle = target.closest("[data-handle]")?.getAttribute("data-handle");
    const p = pointOf(e);
    svgRef.current?.setPointerCapture(e.pointerId);
    if (handle?.startsWith("ol:")) {
      const i = Number(handle.slice(3));
      setCorner(i);
      drag.current = { mode: "corner", index: i };
      return;
    }
    if (outlineDraft) {
      const q = sp(p);
      setOutlineDraft((pts) => (pts && pts.length > 0 && pts[pts.length - 1]!.x === q.x && pts[pts.length - 1]!.y === q.y ? pts : [...(pts ?? []), q]));
      return;
    }
    if (handle && sel) {
      push(doc);
      if (handle === "resize") drag.current = { mode: "resize", sel };
      else if (handle === "rotate") drag.current = { mode: "rotate", sel };
      else if (handle.startsWith("pt:")) drag.current = { mode: "point", sel, index: Number(handle.slice(3)) };
      return;
    }
    if (tool === "polyline") {
      setPolyPts((pts) => [...pts, sp(p)]);
      return;
    }
    if (tool === "select") {
      // Count boxes sit on top, then objects from the front.
      const box = [...doc.boxes].reverse().find((b) => boxHits(b, p));
      const obj = box ? undefined : drawOrder(doc.objects).reverse().find((o) => hits(o, p));
      const next: Sel = box ? { kind: "box", id: box.id } : obj ? { kind: "object", id: obj.id } : null;
      setSel(next);
      if (next && !(obj?.locked)) drag.current = { mode: "move", start: p, orig: doc, sel: next };
      return;
    }
    drag.current = { mode: "create", start: sp(p), tool };
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const p = pointOf(e);
    if (tool === "polyline" || outlineDraft) setHoverPt(sp(p));
    const d = drag.current;
    if (!d) return;
    if (d.mode === "corner") {
      const q = sp(p);
      setOutline((o) => (o ? o.map((pt, i) => (i === d.index ? q : pt)) : o));
      return;
    }
    if (d.mode === "create") {
      const q = sp(p);
      const w = Math.abs(q.x - d.start.x);
      const h = Math.abs(q.y - d.start.y);
      if (w < 0.25 && h < 0.25) return setDraft(null);
      const center = { x: round3((q.x + d.start.x) / 2), y: round3((q.y + d.start.y) / 2) };
      if (d.tool === "box") setDraft(makeBox(center, { w: Math.max(1.5, w), d: Math.max(1.5, h) }));
      else if (d.tool === "line") setDraft(withAbsolutePoints(makeObject("line", center), [d.start, q]));
      else setDraft(makeObject(d.tool as PlanObjectType, center, { w: Math.max(0.25, w), d: Math.max(0.25, h) }));
      return;
    }
    if (d.mode === "move") {
      const dx = snap(p.x - d.start.x, gridStep);
      const dy = snap(p.y - d.start.y, gridStep);
      setDoc({
        objects: d.sel.kind === "object" ? d.orig.objects.map((o) => (o.id === d.sel.id ? moveBy(o, dx, dy) : o)) : d.orig.objects,
        boxes: d.sel.kind === "box" ? d.orig.boxes.map((b) => (b.id === d.sel.id ? { ...b, x: round3(b.x + dx), y: round3(b.y + dy) } : b)) : d.orig.boxes,
      });
      return;
    }
    if (d.mode === "resize") {
      setDoc((cur) => ({
        objects: d.sel.kind === "object" ? cur.objects.map((o) => (o.id === d.sel.id ? resizeObject(o, inRoom(p), gridStep) : o)) : cur.objects,
        boxes: d.sel.kind === "box" ? cur.boxes.map((b) => (b.id === d.sel.id ? resizeBox(b, inRoom(p), gridStep) : b)) : cur.boxes,
      }));
    } else if (d.mode === "rotate") {
      setDoc((cur) => ({ ...cur, objects: cur.objects.map((o) => (o.id === d.sel.id ? { ...o, rotationDeg: angleTo(p, o.x, o.y) } : o)) }));
    } else if (d.mode === "point") {
      setDoc((cur) => ({
        ...cur,
        objects: cur.objects.map((o) => {
          if (o.id !== d.sel.id) return o;
          const abs = absolutePoints(o);
          abs[d.index] = sp(p);
          return withAbsolutePoints(o, abs);
        }),
      }));
    }
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    drag.current = null;
    svgRef.current?.releasePointerCapture?.(e.pointerId);
    if (!d) return;
    if (d.mode === "corner") {
      // Objects follow the walls once the corner is let go, not while it is dragged.
      if (outline) {
        const problem = outlineProblem(outline, widthFt, depthFt);
        if (problem) setMessage({ ok: false, text: `${problem} Drag the corner somewhere else.` });
        else setDocRaw((c) => fitDoc(c, widthFt, depthFt, outline));
      }
      return;
    }
    if (d.mode === "create") {
      const tooSmall = !draft;
      if (d.tool === "box") add(draft && "label" in draft ? (draft as CountBox) : makeBox(d.start), "box");
      else if (d.tool === "line") add(draft ?? withAbsolutePoints(makeObject("line", d.start), [{ x: d.start.x - 1, y: d.start.y }, { x: d.start.x + 1, y: d.start.y }]), "object");
      else add(!tooSmall ? (draft as PlanObject) : makeObject(d.tool as PlanObjectType, d.start), "object");
      setDraft(null);
      return;
    }
    if (d.mode === "move") {
      // The first change of a drag pushes the "before" state once; a click without movement pushes nothing.
      if (JSON.stringify(doc) !== JSON.stringify(d.orig)) push(d.orig);
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return e.shiftKey ? doRedo() : doUndo();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      return doRedo();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      return duplicate();
    }
    if (e.key === "Escape") {
      setOutlineDraft(null);
      setHoverPt(null);
      setTool("select");
      setPolyPts([]);
      setDraft(null);
      return setSel(null);
    }
    if (e.key === "Enter") {
      if (outlineDraft) return finishOutline();
      if (tool === "polyline") return finishPoly();
      if (tool !== "select") {
        // Keyboard way to place something: arm a tool, press Enter on the canvas, and it appears in the middle of the room.
        const at = { x: round3(widthFt / 2), y: round3(depthFt / 2) };
        return tool === "box" ? add(makeBox(at), "box") : add(makeObject(tool, at), "object");
      }
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return remove();
    }
    const step = e.shiftKey ? 1 : gridStep || 0.25;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (move[e.key] && sel) {
      e.preventDefault();
      const [dx, dy] = move[e.key]!;
      change({
        objects: sel.kind === "object" ? doc.objects.map((o) => (o.id === sel.id && !o.locked ? moveBy(o, dx, dy) : o)) : doc.objects,
        boxes: sel.kind === "box" ? doc.boxes.map((b) => (b.id === sel.id ? { ...b, x: round3(b.x + dx), y: round3(b.y + dy) } : b)) : doc.boxes,
      });
    }
  }

  function remove() {
    if (!sel) return;
    if (selectedObject?.locked) return setMessage({ ok: false, text: "Unlock it first." });
    change({ objects: doc.objects.filter((o) => !(sel.kind === "object" && o.id === sel.id)), boxes: doc.boxes.filter((b) => !(sel.kind === "box" && b.id === sel.id)) });
    setSel(null);
  }
  function duplicate() {
    if (selectedObject) add({ ...selectedObject, id: newId(), x: round3(selectedObject.x + 1.5), y: round3(selectedObject.y + 0.5), locked: false, order: selectedObject.order + 1 }, "object");
    else if (selectedBox) add({ ...selectedBox, id: newId(), label: nextBoxLabel(), x: round3(selectedBox.x + 1.5), y: round3(selectedBox.y + 0.5) }, "box");
  }
  const patchObject = (patch: Partial<PlanObject>) => sel && change({ ...doc, objects: doc.objects.map((o) => (o.id === sel.id ? normalizePlanObject({ ...o, ...patch }) : o)) });
  const patchBox = (patch: Partial<CountBox>) => sel && change({ ...doc, boxes: doc.boxes.map((b) => (b.id === sel.id ? { ...b, ...patch } : b)) });

  function setWidth(v: number) {
    setWidthFt(v);
    if (lockAspect && plan.imageWidth && plan.imageHeight) setDepthFt(round3((v * plan.imageHeight) / plan.imageWidth));
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const out = await sendJson<AttendancePlan>(`/api/attendance/plans/${plan.locationId}`, "PUT", { widthFt, depthFt, imageOpacity: opacity, outline, ...fitDoc(doc, widthFt, depthFt) });
      setPlan(out);
      setSaved(current);
      setMessage({ ok: true, text: "Saved." });
      void onSaved();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await fetch(`/api/attendance/plans/${plan.locationId}/image`, { method: "POST", body: form, credentials: "same-origin" });
      const json = (await r.json().catch(() => null)) as (AttendancePlan & { message?: string }) | null;
      if (!r.ok || !json) throw new Error(json?.message ?? `The picture could not be uploaded (${r.status}).`);
      setPlan({ ...plan, hasImage: json.hasImage, imageWidth: json.imageWidth, imageHeight: json.imageHeight, imageVersion: json.imageVersion });
      if (json.imageWidth && json.imageHeight) {
        setLockAspect(true);
        setDepthFt(round3((widthFt * json.imageHeight) / json.imageWidth));
      }
      setMessage({ ok: true, text: "Picture added. Set the room's width in feet and the depth follows the picture." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function removePicture() {
    setBusy(true);
    try {
      const out = await sendJson<AttendancePlan>(`/api/attendance/plans/${plan.locationId}/image`, "DELETE");
      setPlan({ ...plan, hasImage: out.hasImage, imageWidth: null, imageHeight: null, imageVersion: null });
      setLockAspect(false);
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const pad = 1;
  const viewPlan = useMemo(() => ({ ...plan, widthFt, depthFt, imageOpacity: opacity, outline }), [plan, widthFt, depthFt, opacity, outline]);
  const toolList: Tool[] = ["select", "box", "rectangle", "ellipse", "line", "polyline", "stage", "booth", "table", "chair", "chair-row", "person", "label"];
  const toolName = (t: Tool) => (t === "select" ? "Select and move" : t === "box" ? "Count box" : PLAN_OBJECT_LABELS[t]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{plan.locationName}{plan.building ? <span className="ml-2 text-base font-normal text-slate-600 dark:text-slate-300">{plan.building}</span> : null}</h1>
        <div className="flex items-center gap-2">
          <span role="status" aria-live="polite" className={`text-sm ${message?.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-300"}`}>{message?.text}</span>
          <button onClick={doUndo} disabled={undo.length === 0} className={quietBtn} aria-label="Undo"><Undo2 className="h-4 w-4" aria-hidden /></button>
          <button onClick={doRedo} disabled={redo.length === 0} className={quietBtn} aria-label="Redo"><Redo2 className="h-4 w-4" aria-hidden /></button>
          <button onClick={() => void save()} disabled={busy || !dirty} className={primaryBtn}><Save className="h-4 w-4" aria-hidden /> {dirty ? "Save plan" : "Saved"}</button>
        </div>
      </div>

      <div role="toolbar" aria-label="Drawing tools" className="flex flex-wrap gap-1">
        {toolList.map((t) => {
          const Icon = TOOL_ICONS[t]!;
          const on = tool === t;
          return (
            <button key={t} onClick={() => { setTool(t); setPolyPts([]); }} aria-pressed={on} className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"}`}>
              <Icon className="h-4 w-4" aria-hidden /> {toolName(t)}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {outlineDraft ? "Click each corner of the room in order, then double-click or press Enter to close the walls. Escape cancels." : tool === "select" ? "Click a shape to select it, drag to move, use the square handle to resize and the round one to rotate. Arrow keys nudge the selection; Delete removes it." : tool === "polyline" ? "Click to add points, then double-click or press Enter to finish." : tool === "box" ? "Drag where a counter will count a section. Press Enter to put one in the middle." : "Drag on the plan to draw it, or click to place it at its usual size. Press Enter while the plan is focused to put one in the middle."}
      </p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-1.5">Snap
              <select value={gridStep} onChange={(e) => setGridStep(Number(e.target.value))} className={`${inputCls} py-1`}>
                <option value={0}>Off</option><option value={0.0833}>1 in</option><option value={0.25}>3 in</option><option value={0.5}>6 in</option><option value={1}>1 ft</option><option value={3}>3 ft</option>
              </select>
            </label>
            <span className="flex items-center gap-1">
              <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} className={quietBtn} aria-label="Zoom out"><ZoomOut className="h-4 w-4" aria-hidden /></button>
              <span aria-live="polite" className="w-12 text-center">{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom((z) => Math.min(4, z + 0.25))} className={quietBtn} aria-label="Zoom in"><ZoomIn className="h-4 w-4" aria-hidden /></button>
            </span>
          </div>
          <div className="max-h-[75vh] overflow-auto rounded-md border border-slate-300 dark:border-slate-800" tabIndex={0} onKeyDown={onKeyDown} aria-label="Floor plan canvas. Arrow keys move the selected item." role="application">
            <svg
              ref={svgRef}
              viewBox={`${-pad} ${-pad} ${widthFt + pad * 2} ${depthFt + pad * 2}`}
              style={{ width: `${zoom * 100}%`, touchAction: "none", display: "block" }}
              className="select-none text-slate-700 dark:text-slate-300"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onDoubleClick={() => (outlineDraft ? finishOutline() : tool === "polyline" && finishPoly())}
            >
              <Grid w={widthFt} d={depthFt} />
              <PlanBackdrop plan={viewPlan} objects={doc.objects}>
                {doc.boxes.map((b) => <BoxShape key={b.id} b={b} selected={sel?.kind === "box" && sel.id === b.id} />)}
              </PlanBackdrop>
              {draft ? ("label" in draft ? <BoxShape b={draft} /> : <g opacity={0.7}><PlanObjectShape o={draft} /></g>) : null}
              {polyPts.length > 0 ? <polyline points={[...polyPts, ...(hoverPt ? [hoverPt] : [])].map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" /> : null}
              {outlineDraft && outlineDraft.length > 0 ? <polyline points={[...outlineDraft, ...(hoverPt ? [hoverPt] : [])].map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#0d9488" strokeWidth={2.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" /> : null}
              {outlineDraft ? outlineDraft.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={HANDLE * 0.7} fill="#0d9488" pointerEvents="none" />) : null}
              {outline && editCorners && !outlineDraft ? outline.map((p, i) => <circle key={i} data-handle={`ol:${i}`} cx={p.x} cy={p.y} r={HANDLE} fill={corner === i ? "#0d9488" : "#fff"} stroke="#0d9488" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />) : null}
              {selectedObject ? <ObjectHandles o={selectedObject} /> : null}
              {selectedBox ? <BoxHandles b={selectedBox} /> : null}
            </svg>
          </div>
        </div>

        <aside className="space-y-4">
          <section aria-labelledby="room-h" className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <h2 id="room-h" className="mb-2 text-sm font-semibold">Room</h2>
            <div className="grid grid-cols-2 gap-2">
              <label htmlFor={ids.w} className="text-xs">Width (ft)
                <input id={ids.w} type="number" min={3} max={1500} step={1} value={widthFt} onChange={(e) => setWidth(Number(e.target.value) || 1)} onBlur={resizedRoom} className={`${inputCls} mt-0.5 w-full`} />
              </label>
              <label htmlFor={ids.d} className="text-xs">Depth (ft)
                <input id={ids.d} type="number" min={3} max={1500} step={1} value={depthFt} disabled={lockAspect && plan.hasImage} onChange={(e) => setDepthFt(Number(e.target.value) || 1)} onBlur={resizedRoom} className={`${inputCls} mt-0.5 w-full`} />
              </label>
            </div>
            <div className="mt-3 space-y-2 text-sm">
              <label className={`${quietBtn} w-full cursor-pointer justify-center`}>
                <ImageUp className="h-4 w-4" aria-hidden /> {plan.hasImage ? "Replace the picture" : "Add a picture of the room"}
                <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
              </label>
              {plan.hasImage ? (
                <>
                  <label htmlFor={ids.op} className="block text-xs">Picture strength
                    <input id={ids.op} type="range" min={0.1} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-full" />
                  </label>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={lockAspect} onChange={(e) => { setLockAspect(e.target.checked); if (e.target.checked) setWidth(widthFt); }} /> Keep the room in proportion with the picture</label>
                  <button onClick={() => void removePicture()} disabled={busy} className="text-xs text-red-700 underline dark:text-red-300">Remove the picture</button>
                  <p className="text-xs text-slate-600 dark:text-slate-300">The picture is stretched over the whole room. A floor plan seen from above works best.</p>
                </>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-300">A floor plan or a photo from above, PNG, JPEG or WebP up to 8 MiB.</p>
              )}
              <Link
                href={`/attendance/plans/${plan.locationId}/background`}
                onClick={(e) => { if (dirty && !window.confirm("The plan has changes that are not saved. Leave without saving them?")) e.preventDefault(); }}
                className="inline-flex items-center gap-1 text-xs text-brand-700 underline dark:text-brand-300"
              >
                Make it from ceiling fisheye cameras
              </Link>
            </div>
          </section>

          <section aria-labelledby="shape-h" className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <h2 id="shape-h" className="mb-2 text-sm font-semibold">Room shape</h2>
            {outlineDraft ? (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">{outlineDraft.length} corner{outlineDraft.length === 1 ? "" : "s"} so far. Click the next one on the plan.</p>
                <div className="flex flex-wrap gap-1.5">
                  <button onClick={finishOutline} disabled={outlineDraft.length < 3} className={primaryBtn}>Close the walls</button>
                  <button onClick={() => setOutlineDraft((pts) => (pts ? pts.slice(0, -1) : pts))} disabled={outlineDraft.length === 0} className={quietBtn}><Undo2 className="h-4 w-4" aria-hidden /> Remove last corner</button>
                  <button onClick={() => { setOutlineDraft(null); setHoverPt(null); }} className={quietBtn}>Cancel</button>
                </div>
              </div>
            ) : outline ? (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">The room has {outline.length} walls. Nothing can be placed outside them, and people outside them are not counted.</p>
                <div className="flex flex-wrap gap-1.5">
                  <button onClick={() => setEditCorners((v) => !v)} aria-pressed={editCorners} className={quietBtn}>{editCorners ? "Done with corners" : "Move the corners"}</button>
                  {editCorners ? <button onClick={addCorner} className={quietBtn}>Add a corner</button> : null}
                  {editCorners ? <button onClick={removeCorner} disabled={corner === null || outline.length <= 3} className={quietBtn}>Remove this corner</button> : null}
                  <button onClick={() => { setOutlineDraft([]); setEditCorners(false); setTool("select"); }} className={quietBtn}>Draw them again</button>
                  <button onClick={dropOutline} className={quietBtn}>Make it a rectangle again</button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">The room is the rectangle above. If it has an L shape, a cut corner or a balcony, draw its walls and nothing can sit outside them.</p>
                <button onClick={() => { setOutlineDraft([]); setTool("select"); }} className={quietBtn}><Hexagon className="h-4 w-4" aria-hidden /> Draw the room&apos;s walls</button>
              </div>
            )}
          </section>

          <section aria-labelledby="sel-h" className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <h2 id="sel-h" className="mb-2 text-sm font-semibold">{selectedBox ? "Count box" : selectedObject ? PLAN_OBJECT_LABELS[selectedObject.type] : "Nothing selected"}</h2>
            {selectedBox ? (
              <BoxProps b={selectedBox} onPatch={patchBox} onDuplicate={duplicate} onRemove={remove} />
            ) : selectedObject ? (
              <ObjectProps o={selectedObject} onPatch={patchObject} onDuplicate={duplicate} onRemove={remove} onOrder={(dir) => patchObject({ order: dir === "front" ? doc.objects.reduce((m, o) => Math.max(m, o.order), 0) + 1 : doc.objects.reduce((m, o) => Math.min(m, o.order), 0) - 1 })} />
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300">Pick something on the plan or in the list below.</p>
            )}
          </section>

          <section aria-labelledby="list-h" className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <h2 id="list-h" className="mb-2 text-sm font-semibold">On this plan ({doc.boxes.length} boxes, {doc.objects.length} objects)</h2>
            <ul className="max-h-64 space-y-0.5 overflow-auto text-sm">
              {doc.boxes.map((b) => (
                <li key={b.id}><button onClick={() => setSel({ kind: "box", id: b.id })} aria-pressed={sel?.kind === "box" && sel.id === b.id} className={`w-full rounded-sm px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${sel?.kind === "box" && sel.id === b.id ? "bg-brand-50 font-medium dark:bg-brand-950/40" : ""}`}>Count box: {b.label}</button></li>
              ))}
              {drawOrder(doc.objects).reverse().map((o) => (
                <li key={o.id}><button onClick={() => setSel({ kind: "object", id: o.id })} aria-pressed={sel?.kind === "object" && sel.id === o.id} className={`w-full rounded-sm px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800 ${sel?.kind === "object" && sel.id === o.id ? "bg-brand-50 font-medium dark:bg-brand-950/40" : ""}`}>{PLAN_OBJECT_LABELS[o.type]}{o.name ? `: ${o.name}` : ""}{o.locked ? " (locked)" : ""}</button></li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Grid({ w, d }: { w: number; d: number }) {
  const lines: React.ReactNode[] = [];
  for (let x = 0; x <= w; x += 1) lines.push(<line key={`x${x}`} x1={x} x2={x} y1={0} y2={d} stroke="currentColor" strokeOpacity={x % 10 === 0 ? 0.18 : 0.07} strokeWidth={1} vectorEffect="non-scaling-stroke" />);
  for (let y = 0; y <= d; y += 1) lines.push(<line key={`y${y}`} y1={y} y2={y} x1={0} x2={w} stroke="currentColor" strokeOpacity={y % 10 === 0 ? 0.18 : 0.07} strokeWidth={1} vectorEffect="non-scaling-stroke" />);
  return <g pointerEvents="none">{lines}</g>;
}

const HANDLE = 0.7;

function ObjectHandles({ o }: { o: PlanObject }) {
  if (isLine(o)) {
    return (
      <g>
        {absolutePoints(o).map((p, i) => (
          <circle key={i} data-handle={`pt:${i}`} cx={p.x} cy={p.y} r={HANDLE} fill="#fff" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }} />
        ))}
      </g>
    );
  }
  const hw = o.widthFt / 2;
  const hd = o.depthFt / 2;
  return (
    <g transform={`translate(${o.x} ${o.y}) rotate(${o.rotationDeg})`}>
      <rect x={-hw} y={-hd} width={o.widthFt} height={o.depthFt} fill="none" stroke="#2563eb" strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
      {o.locked ? null : (
        <>
          <rect data-handle="resize" x={hw - HANDLE / 2} y={hd - HANDLE / 2} width={HANDLE} height={HANDLE} fill="#fff" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "nwse-resize" }} />
          <line x1={0} x2={0} y1={-hd} y2={-hd - 2.3} stroke="#2563eb" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
          <circle data-handle="rotate" cx={0} cy={-hd - 2.3} r={HANDLE * 0.8} fill="#fff" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "grab" }} />
        </>
      )}
    </g>
  );
}

function BoxHandles({ b }: { b: CountBox }) {
  return (
    <g>
      <rect data-handle="resize" x={b.x + b.widthFt / 2 - HANDLE / 2} y={b.y + b.depthFt / 2 - HANDLE / 2} width={HANDLE} height={HANDLE} fill="#fff" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" style={{ cursor: "nwse-resize" }} />
    </g>
  );
}

function Num({ label, value, onChange, step = 0.25, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  const id = useId();
  return (
    <label htmlFor={id} className="text-xs">{label}
      <input id={id} type="number" step={step} min={min} max={max} value={Number.isFinite(value) ? value : 0} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(v); }} className={`${inputCls} mt-0.5 w-full py-1`} />
    </label>
  );
}

function ObjectProps({ o, onPatch, onDuplicate, onRemove, onOrder }: { o: PlanObject; onPatch: (p: Partial<PlanObject>) => void; onDuplicate: () => void; onRemove: () => void; onOrder: (dir: "front" | "back") => void }) {
  const nameId = useId();
  const line = isLine(o);
  return (
    <div className="space-y-2">
      <label htmlFor={nameId} className="block text-xs">{o.type === "label" ? "Text" : "Name"}
        <input id={nameId} maxLength={100} value={o.name} onChange={(e) => onPatch({ name: e.target.value })} className={`${inputCls} mt-0.5 w-full py-1`} placeholder={o.type === "table" ? "Table 4" : o.type === "chair" ? "Reserved" : ""} />
      </label>
      {!line ? (
        <div className="grid grid-cols-2 gap-2">
          <Num label="Across (ft)" value={o.x} onChange={(x) => onPatch({ x: round3(x) })} />
          <Num label="Down (ft)" value={o.y} onChange={(y) => onPatch({ y: round3(y) })} />
          {o.type !== "chair-row" && o.type !== "label" ? <Num label="Width (ft)" value={o.widthFt} min={0.25} onChange={(w) => onPatch({ widthFt: Math.max(0.1, w) })} /> : null}
          <Num label={o.type === "label" ? "Text size (ft)" : "Depth (ft)"} value={o.depthFt} min={0.5} onChange={(d) => onPatch({ depthFt: Math.max(0.1, d) })} />
          <Num label="Turn (degrees)" value={o.rotationDeg} step={5} min={-360} max={360} onChange={(r) => onPatch({ rotationDeg: r })} />
          {o.type === "chair-row" ? <Num label="Chairs" value={o.count ?? 8} step={1} min={1} max={200} onChange={(c) => onPatch({ count: Math.max(1, Math.round(c)) })} /> : null}
          {o.type === "chair-row" ? <Num label="Spacing (ft)" value={o.spacingFt ?? 1.8} step={0.1} min={0.3} max={16} onChange={(s) => onPatch({ spacingFt: s })} /> : null}
        </div>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-300">Drag the round handles to move the ends.</p>
      )}
      <div className="flex items-center gap-3 text-xs">
        <label className="flex items-center gap-1">Color <input type="color" value={o.color ?? OBJECT_COLORS[o.type]} onChange={(e) => onPatch({ color: e.target.value })} aria-label="Color" /></label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={o.locked} onChange={(e) => onPatch({ locked: e.target.checked })} /> Locked</label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button onClick={() => onOrder("front")} className={quietBtn}>Bring to front</button>
        <button onClick={() => onOrder("back")} className={quietBtn}>Send to back</button>
        <button onClick={onDuplicate} className={quietBtn}><Copy className="h-4 w-4" aria-hidden /> Copy</button>
        <button onClick={onRemove} className={quietBtn}><Trash2 className="h-4 w-4" aria-hidden /> Delete</button>
      </div>
    </div>
  );
}

function BoxProps({ b, onPatch, onDuplicate, onRemove }: { b: CountBox; onPatch: (p: Partial<CountBox>) => void; onDuplicate: () => void; onRemove: () => void }) {
  const nameId = useId();
  const capId = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={nameId} className="block text-xs">What the counter sees
        <input id={nameId} maxLength={60} value={b.label} onChange={(e) => onPatch({ label: e.target.value })} className={`${inputCls} mt-0.5 w-full py-1`} placeholder="Left block" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <Num label="Across (ft)" value={b.x} onChange={(x) => onPatch({ x: round3(x) })} />
        <Num label="Down (ft)" value={b.y} onChange={(y) => onPatch({ y: round3(y) })} />
        <Num label="Width (ft)" value={b.widthFt} min={1.5} onChange={(w) => onPatch({ widthFt: Math.max(1.5, w) })} />
        <Num label="Depth (ft)" value={b.depthFt} min={1.5} onChange={(d) => onPatch({ depthFt: Math.max(1.5, d) })} />
      </div>
      <label htmlFor={capId} className="block text-xs">Seats (optional)
        <input id={capId} type="number" min={0} max={100000} value={b.capacity ?? ""} onChange={(e) => onPatch({ capacity: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value))) })} className={`${inputCls} mt-0.5 w-full py-1`} />
      </label>
      <label className="flex items-center gap-1 text-xs">Color <input type="color" value={b.color ?? "#2563eb"} onChange={(e) => onPatch({ color: e.target.value })} aria-label="Color" /></label>
      <p className="text-xs text-slate-600 dark:text-slate-300">Renaming a box keeps the numbers already counted in it.</p>
      <div className="flex gap-1.5">
        <button onClick={onDuplicate} className={quietBtn}><Copy className="h-4 w-4" aria-hidden /> Copy</button>
        <button onClick={onRemove} className={quietBtn}><Trash2 className="h-4 w-4" aria-hidden /> Delete</button>
      </div>
    </div>
  );
}

