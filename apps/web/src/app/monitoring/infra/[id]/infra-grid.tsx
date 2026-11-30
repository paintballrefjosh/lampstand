"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import GridLayout, { WidthProvider, type Layout } from "react-grid-layout";
import {
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  Check,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Pencil,
  RotateCcw,
} from "lucide-react";
import {
  INFRA_LAYOUT_COLS,
  arrangeInfraCards,
  infraCardDef,
  moveInOrder,
  packByPosition,
  packOrdered,
  resizeCard,
  storeArrangement,
  type InfraCardPlacement,
  type PackedCard,
} from "@lampstand/shared";

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

const ReactGridLayout = WidthProvider(GridLayout);
const ROW_HEIGHT = 60;

export interface CardSpec {
  id: string;
  /** The card's content. Present only when this host has data for it. */
  node: ReactNode;
}

/** Phones (below Tailwind's sm breakpoint) get one column and never change the saved desktop layout. */
function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return wide;
}

/** True when a card's scrolling body has more than fits; such a body must be reachable by keyboard. */
export function useScrollable(ref: RefObject<HTMLElement | null>): boolean {
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setScrollable(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [ref]);
  return scrollable;
}

type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * The host page's cards: each person moves, resizes and hides them (desktop), and the layout is saved for them
 * in the database. Keyboard users get labelled buttons on every card; mouse users can also drag and resize.
 * The layout state is separate from the live data, so a refresh never moves cards mid-edit.
 */
export function InfraCardGrid({
  cards,
  initialLayout,
  controls,
}: {
  cards: CardSpec[];
  initialLayout: InfraCardPlacement[];
  /** Shown above the cards, e.g. the history range buttons. */
  controls?: ReactNode;
}) {
  const [stored, setStored] = useState<InfraCardPlacement[]>(initialLayout);
  const storedRef = useRef(stored);
  const [editMode, setEditMode] = useState(false);
  const [save, setSave] = useState<SaveState>("idle");
  const [announce, setAnnounce] = useState("");
  const wide = useWide();
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  // The control to keep the keyboard on after a change: moving a card re-orders the page, and hiding or showing
  // one removes the button that was pressed. Either would otherwise drop focus to the top of the document.
  const rootRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<{ label: string; cardId?: string } | null>(null);

  const presentKey = cards.map((c) => c.id).join("|");
  const presentIds = useMemo(() => (presentKey ? presentKey.split("|") : []), [presentKey]);
  const arranged = useMemo(() => arrangeInfraCards(stored, presentIds), [stored, presentIds]);
  const nodeOf = useMemo(() => new Map(cards.map((c) => [c.id, c.node])), [cards]);

  // Every change is saved as the state at the moment the request goes out, so a slow earlier save can
  // never overwrite a newer one. Saves run one after another.
  function queueSave(): void {
    setSave("saving");
    saveChain.current = saveChain.current.then(async () => {
      try {
        const res = await fetch("/api/dashboard/infra-layout", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ layout: storedRef.current }),
          credentials: "same-origin",
        });
        setSave(res.ok ? "saved" : "error");
      } catch {
        setSave("error");
      }
    });
  }

  function commit(visible: PackedCard[], hidden: string[], message: string): void {
    const next = storeArrangement(storedRef.current, visible, hidden);
    storedRef.current = next;
    setStored(next);
    setAnnounce(message);
    queueSave();
  }

  useEffect(() => {
    const want = focusNext.current;
    const root = rootRef.current;
    if (!want || !root) return;
    focusNext.current = null;
    const buttons = Array.from(root.querySelectorAll("button"));
    const target =
      buttons.find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === want.label && !b.disabled) ??
      // The button just used is now disabled (the card reached an end or a limit): stay on the same card.
      buttons.find((b) => !b.disabled && b.closest("[data-card-id]")?.getAttribute("data-card-id") === want.cardId);
    target?.focus();
  }, [stored]);

  function titleOf(id: string): string {
    return infraCardDef(id)?.title ?? id;
  }

  function moveCard(id: string, delta: -1 | 1): void {
    const next = moveInOrder(arranged.visible, id, delta);
    if (!next) return;
    const at = next.findIndex((c) => c.id === id) + 1;
    focusNext.current = { label: `Move ${titleOf(id)} ${delta < 0 ? "earlier" : "later"}`, cardId: id };
    commit(next, arranged.hidden, `${titleOf(id)} moved to position ${at} of ${next.length}.`);
  }

  function resize(id: string, dw: number, dh: number): void {
    const next = resizeCard(arranged.visible, id, dw, dh);
    const card = arranged.visible.find((c) => c.id === id);
    if (!next || !card) {
      setAnnounce(`${titleOf(id)} cannot be resized further that way.`);
      return;
    }
    const after = next.find((c) => c.id === id)!;
    const word = dw < 0 ? "narrower" : dw > 0 ? "wider" : dh < 0 ? "shorter" : "taller";
    focusNext.current = { label: `Make ${titleOf(id)} ${word}`, cardId: id };
    commit(next, arranged.hidden, `${titleOf(id)} is now ${after.w} of ${INFRA_LAYOUT_COLS} columns wide and ${after.h} rows tall.`);
  }

  function hide(id: string): void {
    const rest = packOrdered(arranged.visible.filter((c) => c.id !== id));
    focusNext.current = { label: `Show ${titleOf(id)}` };
    commit(rest, [...arranged.hidden, id], `${titleOf(id)} hidden. Bring it back from Hidden cards.`);
  }

  function show(id: string): void {
    const saved = storedRef.current.find((s) => s.id === id);
    const def = infraCardDef(id);
    const w = saved?.w ?? def?.defaultW ?? INFRA_LAYOUT_COLS;
    const h = saved?.h ?? def?.defaultH ?? 4;
    const next = packOrdered([...arranged.visible, { id, w, h }]);
    focusNext.current = { label: `Hide ${titleOf(id)}`, cardId: id };
    commit(next, arranged.hidden.filter((x) => x !== id), `${titleOf(id)} shown at the end of the layout.`);
  }

  function resetLayout(): void {
    if (!window.confirm("Reset the layout of this page to the default? Your saved arrangement is removed.")) return;
    setSave("saving");
    // Queued behind earlier saves, so one still on its way cannot bring the old layout back after the reset.
    saveChain.current = saveChain.current.then(async () => {
      try {
        const res = await fetch("/api/dashboard/infra-layout", { method: "DELETE", credentials: "same-origin" });
        if (!res.ok) throw new Error(String(res.status));
        storedRef.current = [];
        setStored([]);
        setAnnounce("Layout reset to the default.");
        setSave("saved");
      } catch {
        setSave("error");
      }
    });
  }

  function dragged(layout: Layout[]): PackedCard[] {
    return packByPosition(layout.map((l) => ({ id: l.i, x: l.x, y: l.y, w: l.w, h: l.h })));
  }

  const layoutItems: Layout[] = useMemo(() => {
    return arranged.visible.map((c) => {
      const def = infraCardDef(c.id);
      return {
        i: c.id,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        minW: Math.min(def?.minW ?? 1, c.w),
        minH: def?.minH ?? 1,
      };
    });
  }, [arranged]);

  const editing = wide && editMode;
  const visibleCount = arranged.visible.length;
  const hiddenCount = arranged.hidden.length;

  return (
    <div ref={rootRef} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {controls}
        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          {save === "saving" ? (
            <span role="status" className="text-slate-500 dark:text-slate-400">Saving layout…</span>
          ) : save === "saved" ? (
            <span role="status" className="text-emerald-700 dark:text-emerald-400">Layout saved</span>
          ) : null}
          {save === "error" ? (
            <span role="alert" className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              Layout not saved. It is still shown here, but a reload will show the last saved one.
              <button
                type="button"
                onClick={() => queueSave()}
                className="rounded-md border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-900/30"
              >
                Try saving again
              </button>
            </span>
          ) : null}
          {wide ? (
            editMode ? (
              <>
                <button
                  type="button"
                  onClick={resetLayout}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden /> Reset layout
                </button>
                <button
                  type="button"
                  onClick={() => setEditMode(false)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700"
                >
                  <Check className="h-4 w-4" aria-hidden /> Done
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setEditMode(true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Pencil className="h-4 w-4" aria-hidden /> Customise layout
              </button>
            )
          ) : null}
        </div>
      </div>

      {editing ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Use the buttons on each card to move it earlier or later, change its width or height, or hide it. You can also drag a card by its name bar or drag its corner. Changes are saved for you and apply to every host.
        </p>
      ) : null}

      {wide && hiddenCount > 0 ? (
        <section aria-label="Hidden cards" className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400">Hidden cards:</span>
          {arranged.hidden.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => show(id)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden /> Show {titleOf(id)}
            </button>
          ))}
        </section>
      ) : null}

      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>

      {visibleCount === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {hiddenCount > 0 && wide ? "Every card is hidden. Show one from Hidden cards." : "No cards to show for this host yet."}
        </p>
      ) : !wide ? (
        // Phones: one column in the saved reading order. Cards take the height of their content (charts have a
        // fixed one), so nothing is clipped; fixed grid rows only make sense side by side.
        <div className="space-y-3">
          {arranged.visible.map((c) => (
            <div key={c.id} data-card-id={c.id} className={c.id.startsWith("history.") ? "h-64" : undefined}>
              {nodeOf.get(c.id)}
            </div>
          ))}
        </div>
      ) : (
        <ReactGridLayout
          className="infra-cards"
          layout={layoutItems}
          cols={INFRA_LAYOUT_COLS}
          rowHeight={ROW_HEIGHT}
          isDraggable={editing}
          isResizable={editing}
          draggableHandle=".infra-card-handle"
          draggableCancel="button"
          margin={[12, 12]}
          containerPadding={[0, 0]}
          onDragStop={(l) => {
            const next = dragged(l);
            commit(next, arranged.hidden, "Card moved.");
          }}
          onResizeStop={(l) => {
            const next = dragged(l);
            const moved = next.find((c) => {
              const prev = arranged.visible.find((p) => p.id === c.id);
              return prev && (prev.w !== c.w || prev.h !== c.h);
            });
            commit(next, arranged.hidden, moved ? `${titleOf(moved.id)} resized.` : "Card resized.");
          }}
        >
          {arranged.visible.map((c, idx) => {
            const def = infraCardDef(c.id);
            const title = def?.title ?? c.id;
            const count = arranged.visible.length;
            return (
              <div key={c.id} data-card-id={c.id} className="flex h-full min-h-0 flex-col">
                {editing ? (
                  <div className="mb-1 flex h-8 shrink-0 items-center gap-1 rounded-md border border-dashed border-brand-500 bg-white px-1 dark:bg-slate-950">
                    <span className="infra-card-handle flex min-w-0 flex-1 cursor-move items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                      <GripVertical className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{title}</span>
                    </span>
                    <CardButton label={`Move ${title} earlier`} disabled={idx === 0} onClick={() => moveCard(c.id, -1)}>
                      <ChevronUp className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Move ${title} later`} disabled={idx === count - 1} onClick={() => moveCard(c.id, 1)}>
                      <ChevronDown className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Make ${title} narrower`} disabled={c.w <= (def?.minW ?? 1)} onClick={() => resize(c.id, -1, 0)}>
                      <ChevronsLeft className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Make ${title} wider`} disabled={c.w >= INFRA_LAYOUT_COLS} onClick={() => resize(c.id, 1, 0)}>
                      <ChevronsRight className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Make ${title} shorter`} disabled={c.h <= (def?.minH ?? 1)} onClick={() => resize(c.id, 0, -1)}>
                      <ChevronsUp className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Make ${title} taller`} onClick={() => resize(c.id, 0, 1)}>
                      <ChevronsDown className="h-4 w-4" aria-hidden />
                    </CardButton>
                    <CardButton label={`Hide ${title}`} onClick={() => hide(c.id)}>
                      <EyeOff className="h-4 w-4" aria-hidden />
                    </CardButton>
                  </div>
                ) : null}
                <div className="min-h-0 flex-1">{nodeOf.get(c.id)}</div>
              </div>
            );
          })}
        </ReactGridLayout>
      )}
    </div>
  );
}

function CardButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-600 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
    >
      {children}
    </button>
  );
}
