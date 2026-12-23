"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import GridLayout, { WidthProvider, type Layout } from "react-grid-layout";
import { Check, Eye, EyeOff, GripVertical, LayoutGrid, RotateCcw, ScrollText } from "lucide-react";
import {
  HOST_GRID_COLS,
  HOST_SCROLL_ROWS,
  findHostCard,
  hostCardScrolls,
  placeNewCards,
  type HostCardPlacement,
  type HostLayout,
} from "@lampstand/shared";

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

/**
 * The cards of a host's detail page, which each person can move, resize and hide (docs: .claude/rules/monitoring.md, "Host
 * page cards"). One arrangement per person for every host, saved through /api/dashboard/host-layout. A card that was never
 * resized follows its content; resizing it fixes its height and the card then scrolls inside. A list card can also be set to
 * scroll without resizing: it follows its content up to HOST_SCROLL_ROWS. Under 768 px the cards stack in reading order and
 * cannot be arranged.
 */
const ReactGridLayout = WidthProvider(GridLayout);
// A coarse grid on purpose: 12 columns across and rows of 20 px with 12 px between, so a card moves and resizes in clear steps
// (32 px up and down, a column across) and neighbors line up. A card that fits its content takes the rows that hold it.
const ROW_HEIGHT = 20;
const GAP = 12;
const FALLBACK_ROWS = 6;
const MIN_ROWS = 2;
/** Rows a Shift+Up or Shift+Down changes a card's height by. */
const KEY_ROWS = 1;

export interface HostCardEntry {
  id: string;
  node: ReactNode;
  /** Columns when the person has not resized it (the page widens stat boxes when one is missing). */
  w?: number;
}

type Placement = { x: number; y: number; w: number; h: number | null; scroll?: boolean };

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 767px)");
    const update = () => setNarrow(q.matches);
    update();
    q.addEventListener("change", update);
    return () => q.removeEventListener("change", update);
  }, []);
  return narrow;
}

const rowsFor = (px: number) => Math.max(MIN_ROWS, Math.ceil((px + GAP) / (ROW_HEIGHT + GAP)));
const pxFor = (rows: number) => rows * (ROW_HEIGHT + GAP) - GAP;

/** Rows a card takes now: as resized, else what its content needs, capped while it scrolls. */
function shownRows(id: string, p: Placement, natural: number | undefined): number {
  if (p.h !== null) return p.h;
  const rows = natural ?? FALLBACK_ROWS;
  return hostCardScrolls(id, p) ? Math.min(rows, HOST_SCROLL_ROWS) : rows;
}

/**
 * A card in its slot. Reports the natural height of its content, and sizes the card to the whole rows it takes, so its
 * bottom edge lands on the grid. `fixed` is the height of a resized card; `max` is where a scrolling card stops growing.
 */
function CardBody({
  onHeight,
  fixed,
  max,
  className,
  children,
}: {
  onHeight: (px: number) => void;
  fixed: number | null;
  max: number | null;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrolls = fixed !== null || max !== null;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const content = new MutationObserver(() => report());
    function report() {
      if (!el) return;
      const card = el.firstElementChild as HTMLElement | null;
      const scrolled = card?.scrollTop ?? 0;
      // Measured without the sizing, or a card could never get shorter again.
      el.style.minHeight = "";
      el.style.height = "";
      const px = el.offsetHeight;
      const rows = fixed ?? Math.min(rowsFor(px), max ?? Infinity);
      el.style[scrolls ? "height" : "minHeight"] = `${pxFor(rows)}px`;
      if (card) {
        card.scrollTop = scrolled;
        // A box that scrolls must be reachable by keyboard.
        if (card.scrollHeight > card.clientHeight + 1) card.tabIndex = 0;
        else card.removeAttribute("tabindex");
      }
      content.takeRecords(); // our own changes
      onHeight(px);
    }
    report();
    // The observer of sizes sees a change of width; what happens inside a sized card need not change its size.
    const size = new ResizeObserver(report);
    size.observe(el);
    content.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => {
      size.disconnect();
      content.disconnect();
    };
  }, [onHeight, fixed, max, scrolls]);
  return (
    <div ref={ref} className={`flex flex-col *:grow ${scrolls ? "*:min-h-0 *:overflow-auto" : ""} ${className}`}>
      {children}
    </div>
  );
}

/**
 * While arranging: a drawing-board grid behind the cards, dotted guides with a heavier point where they cross. A guide runs down
 * the middle of each gap, so the drawing reaches half a gap past the cards on every side and a column is exactly 1/12 of it.
 */
function Guides() {
  const id = useId().replace(/:/g, "");
  const step = ROW_HEIGHT + GAP;
  const columns = Array.from({ length: HOST_GRID_COLS + 1 }, (_, i) => `${(i * 100) / HOST_GRID_COLS}%`);
  return (
    <svg
      aria-hidden
      data-testid="host-card-guides"
      className="pointer-events-none absolute overflow-visible"
      style={{ left: -GAP / 2, top: -GAP / 2, width: `calc(100% + ${GAP}px)`, height: `calc(100% + ${GAP}px)` }}
    >
      <defs>
        <pattern id={`${id}-row`} patternUnits="userSpaceOnUse" y={-0.5} width={5} height={step}>
          <rect width={1.5} height={1} className="fill-slate-300 dark:fill-slate-700" />
        </pattern>
        <pattern id={`${id}-point`} patternUnits="userSpaceOnUse" x={-3} y={-3} width={6} height={step}>
          <circle cx={3} cy={3} r={1.75} className="fill-slate-400 dark:fill-slate-500" />
        </pattern>
      </defs>
      <rect y={-0.5} width="100%" height="100%" fill={`url(#${id}-row)`} />
      {columns.map((x) => (
        <svg key={x} x={x} overflow="visible">
          <line y2="100%" strokeWidth={1} strokeDasharray="1.5 3.5" className="stroke-slate-300 dark:stroke-slate-700" />
          <rect x={-3} y={-3} width={6} height="100%" fill={`url(#${id}-point)`} />
        </svg>
      ))}
    </svg>
  );
}

const button =
  "inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900";

export function HostCardGrid({ entries, initialLayout }: { entries: HostCardEntry[]; initialLayout: HostLayout }) {
  const narrow = useNarrow();
  const [edit, setEdit] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [announce, setAnnounce] = useState("");
  // Everything saved, for every host: places of cards this host does not show are kept for the hosts that do.
  const stored = useRef<HostLayout>(initialLayout);
  const [hidden, setHidden] = useState<string[]>(initialLayout.hidden);
  const [placed, setPlaced] = useState<Record<string, Placement>>(() =>
    Object.fromEntries(initialLayout.cards.map((c) => [c.id, { x: c.x, y: c.y, w: c.w, h: c.h, scroll: c.scroll }])),
  );
  const [rows, setRows] = useState<Record<string, number>>({});

  const shown = useMemo(() => entries.filter((e) => !hidden.includes(e.id)), [entries, hidden]);
  const hiddenEntries = useMemo(() => entries.filter((e) => hidden.includes(e.id)), [entries, hidden]);

  // Places for cards this person has not placed yet (a new card, or one just shown again): below everything, flowing.
  const positions = useMemo(() => {
    const have = shown.filter((e) => placed[e.id]);
    const missing = shown.filter((e) => !placed[e.id]);
    const base: HostCardPlacement[] = have.map((e) => ({ id: e.id, ...placed[e.id]! }));
    const widths = Object.fromEntries(missing.flatMap((e) => (e.w ? [[e.id, e.w]] : [])));
    const fresh = placeNewCards(missing.map((e) => e.id), base, widths);
    const out: Record<string, Placement> = {};
    for (const p of [...base, ...fresh]) out[p.id] = { x: p.x, y: p.y, w: p.w, h: p.h, scroll: p.scroll };
    return out;
  }, [shown, placed]);

  const layout = useMemo<Layout[]>(
    () =>
      shown.map((e) => {
        const p = positions[e.id]!;
        const def = findHostCard(e.id);
        return {
          i: e.id,
          x: p.x,
          y: p.y,
          w: p.w,
          h: shownRows(e.id, p, rows[e.id]),
          minW: def?.minW ?? 2,
          minH: MIN_ROWS,
        };
      }),
    [shown, positions, rows],
  );

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // An arrangement waiting for its save; sent at once when the person leaves the page, so a quick move is not lost.
  const pending = useRef<HostLayout | null>(null);
  useEffect(() => {
    const flush = () => {
      const doc = pending.current;
      if (!doc) return;
      pending.current = null;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      void fetch("/api/dashboard/host-layout", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(doc),
        credentials: "same-origin",
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  const persist = useCallback((nextPlaced: Record<string, Placement>, nextHidden: string[]) => {
    const ids = new Set(Object.keys(nextPlaced));
    const kept = stored.current.cards.filter((c) => !ids.has(c.id) && !nextHidden.includes(c.id));
    const cards: HostCardPlacement[] = [
      ...kept,
      ...Object.entries(nextPlaced)
        .filter(([id]) => !nextHidden.includes(id))
        .map(([id, p]) => ({ id, ...p })),
    ];
    const doc: HostLayout = { cards, hidden: nextHidden };
    stored.current = doc;
    pending.current = doc;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      pending.current = null;
      setSaveStatus("saving");
      try {
        const res = await fetch("/api/dashboard/host-layout", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(doc),
          credentials: "same-origin",
        });
        if (!res.ok) throw new Error(String(res.status));
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus("idle"), 1200);
      } catch {
        setSaveStatus("error");
      }
    }, 600);
  }, []);

  /** Places taken from the grid's own answer: the grid closes the gaps, a fitted card keeps fitting. */
  const fromLayout = useCallback(
    (next: Layout[], prev: Record<string, Placement>, fixed?: { id: string; h: number }): Record<string, Placement> => {
      const out: Record<string, Placement> = { ...prev };
      for (const l of next) {
        const before = prev[l.i];
        const manual = fixed?.id === l.i ? fixed.h : before?.h ?? null;
        out[l.i] = { x: l.x, y: l.y, w: l.w, h: manual === null ? null : l.h, scroll: before?.scroll };
      }
      return out;
    },
    [],
  );

  const onLayoutChange = useCallback(
    (next: Layout[]) => {
      setPlaced((prev) => {
        const merged = fromLayout(next, prev);
        const same = Object.keys(merged).length === Object.keys(prev).length && Object.entries(merged).every(([id, p]) => {
          const o = prev[id];
          return o && o.x === p.x && o.y === p.y && o.w === p.w && o.h === p.h && o.scroll === p.scroll;
        });
        return same ? prev : merged;
      });
    },
    [fromLayout],
  );

  const settle = useCallback(
    (next: Layout[], fixed?: { id: string; h: number }) => {
      const merged = fromLayout(next, positions, fixed);
      setPlaced(merged);
      persist(merged, hidden);
    },
    [fromLayout, positions, hidden, persist],
  );

  function hide(id: string) {
    const nextHidden = [...hidden, id];
    setHidden(nextHidden);
    persist(positions, nextHidden);
    setAnnounce(`${findHostCard(id)?.title ?? id} hidden. It is listed under Hidden cards.`);
  }

  function show(id: string) {
    const nextHidden = hidden.filter((h) => h !== id);
    const nextPlaced = { ...positions };
    delete nextPlaced[id];
    setHidden(nextHidden);
    setPlaced(nextPlaced);
    persist(nextPlaced, nextHidden);
    setAnnounce(`${findHostCard(id)?.title ?? id} shown again, at the end.`);
  }

  /** Turning scrolling on or off also gives up a resized height. */
  function toggleScroll(id: string) {
    const p = positions[id]!;
    const scroll = !hostCardScrolls(id, p);
    const merged = { ...positions, [id]: { ...p, h: null, scroll } };
    setPlaced(merged);
    persist(merged, hidden);
    const title = findHostCard(id)?.title ?? id;
    setAnnounce(scroll ? `${title} now scrolls inside.` : `${title} now grows to show everything.`);
  }

  async function reset() {
    if (!confirm("Put the cards back where they were and show every card?")) return;
    // A save still waiting would put the old arrangement back after the reset.
    if (saveTimer.current) clearTimeout(saveTimer.current);
    pending.current = null;
    const res = await fetch("/api/dashboard/host-layout", { method: "DELETE", credentials: "same-origin" });
    if (!res.ok) {
      setSaveStatus("error");
      return;
    }
    stored.current = { cards: [], hidden: [] };
    setHidden([]);
    setPlaced({});
    setAnnounce("Cards put back where they were.");
  }

  /** Reading order: top to bottom, then left to right. */
  const order = useMemo(
    () => [...shown].sort((a, b) => positions[a.id]!.y - positions[b.id]!.y || positions[a.id]!.x - positions[b.id]!.x).map((e) => e.id),
    [shown, positions],
  );

  /** Keyboard: arrows move a card earlier or later in reading order, Shift+arrows change its size. */
  function onGripKey(id: string, e: KeyboardEvent<HTMLButtonElement>) {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const title = findHostCard(id)?.title ?? id;
    const p = positions[id]!;
    if (e.shiftKey) {
      const def = findHostCard(id);
      let next: Placement = p;
      let said = "";
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const w = Math.max(def?.minW ?? 2, Math.min(HOST_GRID_COLS, p.w + (e.key === "ArrowRight" ? 1 : -1)));
        next = { ...p, w, x: Math.min(p.x, HOST_GRID_COLS - w) };
        said = `${title} is now ${w} of ${HOST_GRID_COLS} columns wide.`;
      } else {
        const h = Math.max(MIN_ROWS, shownRows(id, p, rows[id]) + (e.key === "ArrowDown" ? KEY_ROWS : -KEY_ROWS));
        next = { ...p, h };
        said = `${title} is now ${e.key === "ArrowDown" ? "taller" : "shorter"}, ${h} rows high.`;
      }
      const merged = { ...positions, [id]: next };
      setPlaced(merged);
      persist(merged, hidden);
      setAnnounce(said);
      return;
    }
    const at = order.indexOf(id);
    const to = at + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1);
    if (to < 0 || to >= order.length) {
      setAnnounce(`${title} is already ${to < 0 ? "first" : "last"}.`);
      return;
    }
    const nextOrder = [...order];
    nextOrder.splice(at, 1);
    nextOrder.splice(to, 0, id);
    const fresh = placeNewCards(nextOrder, [], Object.fromEntries(nextOrder.map((x) => [x, positions[x]!.w])));
    const merged = { ...positions };
    for (const f of fresh) merged[f.id] = { ...positions[f.id]!, x: f.x, y: f.y, w: f.w };
    setPlaced(merged);
    persist(merged, hidden);
    setAnnounce(`${title} moved to position ${to + 1} of ${order.length}.`);
  }

  const heightOf = useCallback(
    (id: string) => (px: number) => {
      const r = rowsFor(px);
      setRows((prev) => (prev[id] === r ? prev : { ...prev, [id]: r }));
    },
    [],
  );
  // A stable callback per card, so the observer is not torn down on every render.
  const heightCallbacks = useRef(new Map<string, (px: number) => void>());
  const heightFor = (id: string) => {
    let cb = heightCallbacks.current.get(id);
    if (!cb) {
      cb = heightOf(id);
      heightCallbacks.current.set(id, cb);
    }
    return cb;
  };

  const controls = narrow ? null : (
    <div className="flex flex-wrap items-center gap-2">
      {saveStatus === "saving" ? <span className="text-xs text-slate-500 dark:text-slate-400">Saving…</span> : null}
      {saveStatus === "saved" ? <span className="text-xs text-emerald-700 dark:text-emerald-400">Saved</span> : null}
      {saveStatus === "error" ? <span className="text-xs text-rose-700 dark:text-rose-400">Could not save the arrangement</span> : null}
      {edit ? (
        <>
          <button type="button" onClick={() => void reset()} className={button}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reset layout
          </button>
          <button
            type="button"
            onClick={() => setEdit(false)}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-700"
          >
            <Check className="h-3.5 w-3.5" aria-hidden /> Done
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setEdit(true)} className={button}>
          <LayoutGrid className="h-3.5 w-3.5" aria-hidden /> Arrange cards
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-2">{controls}</div>
      <div role="status" aria-live="polite" className="sr-only" data-testid="host-card-announce">
        {announce}
      </div>

      {edit && !narrow ? (
        <div className="rounded-md border border-dashed border-slate-300 p-3 text-xs dark:border-slate-700">
          <p className="text-slate-600 dark:text-slate-300">
            Drag a card by its handle to move it, and pull its corner to resize it. Cards snap to the guides (12 columns across), and the gaps close up by themselves. A list card has a button to make it scroll inside instead of growing. With the keyboard, focus a handle and use the
            arrow keys to move a card earlier or later, and Shift with the arrow keys to change its width or height. The same arrangement is used for every host and
            is kept for you only. Hiding a card changes nothing about what is collected or alerted on.
          </p>
          {hiddenEntries.length ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-700 dark:text-slate-200">Hidden cards:</span>
              {hiddenEntries.map((e) => (
                <button key={e.id} type="button" onClick={() => show(e.id)} className={button}>
                  <Eye className="h-3.5 w-3.5" aria-hidden /> Show {findHostCard(e.id)?.title ?? e.id}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {narrow ? (
        <div className="space-y-3">
          {order.map((id) => (
            <div key={id}>{shown.find((e) => e.id === id)?.node}</div>
          ))}
        </div>
      ) : (
        <div className="relative">
        {edit ? <Guides /> : null}
        <ReactGridLayout
          className="layout"
          layout={layout}
          cols={HOST_GRID_COLS}
          rowHeight={ROW_HEIGHT}
          margin={[GAP, GAP]}
          containerPadding={[0, 0]}
          isDraggable={edit}
          isResizable={edit}
          draggableHandle=".host-card-handle"
          onLayoutChange={onLayoutChange}
          onDragStop={(next) => settle(next)}
          onResizeStop={(next, before, after) => settle(next, before.h !== after.h ? { id: after.i, h: after.h } : undefined)}
        >
          {shown.map((e) => {
            const p = positions[e.id]!;
            const title = findHostCard(e.id)?.title ?? e.id;
            const ring = edit ? "rounded-md ring-2 ring-brand-500/30" : "";
            return (
              <div key={e.id} data-card-id={e.id}>
                {edit ? (
                  <div className="absolute -top-3 left-2 z-10 flex items-center gap-0.5 rounded-md border border-slate-300 bg-white px-1 py-0.5 text-xs shadow-xs dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      className="host-card-handle inline-flex cursor-grab items-center gap-1 rounded-sm px-1 py-0.5 text-slate-700 hover:bg-slate-100 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-200 dark:hover:bg-slate-800"
                      aria-label={`Move or resize ${title}`}
                      title="Drag to move. Arrow keys move it earlier or later; Shift and the arrow keys resize it."
                      onKeyDown={(ev) => onGripKey(e.id, ev)}
                    >
                      <GripVertical className="h-3.5 w-3.5" aria-hidden />
                      <span className="max-w-40 truncate">{title}</span>
                    </button>
                    {findHostCard(e.id)?.scroll ? (
                      <button
                        type="button"
                        onClick={() => toggleScroll(e.id)}
                        aria-label={`Scroll inside ${title}`}
                        aria-pressed={hostCardScrolls(e.id, p)}
                        title={hostCardScrolls(e.id, p) ? "Scrolls inside. Press to grow to show everything." : "Grows to show everything. Press to scroll inside."}
                        className={`inline-flex h-6 w-6 items-center justify-center rounded focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-brand-500 ${
                          hostCardScrolls(e.id, p)
                            ? "bg-brand-600 text-white hover:bg-brand-700"
                            : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                        }`}
                      >
                        <ScrollText className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => hide(e.id)}
                      aria-label={`Hide ${title}`}
                      title="Hide this card"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-slate-700 hover:bg-slate-100 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <EyeOff className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                ) : null}
                <CardBody
                  onHeight={heightFor(e.id)}
                  fixed={p.h}
                  max={p.h === null && hostCardScrolls(e.id, p) ? HOST_SCROLL_ROWS : null}
                  className={ring}
                >
                  {e.node}
                </CardBody>
              </div>
            );
          })}
        </ReactGridLayout>
        </div>
      )}
    </div>
  );
}
