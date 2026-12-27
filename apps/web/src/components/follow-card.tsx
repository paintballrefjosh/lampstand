"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Gap between the pointer and the card, and the least room kept from the window's edges, in px. */
const OFFSET = 16;
const EDGE = 8;
const CARD_MAX_WIDTH = 560;

/**
 * A card that follows the mouse while it is over one of a list's rows (or cards). Mouse only: touch and the keyboard open
 * the thing's own page, which shows the same and more. `render` gives the card's content for the item under the pointer,
 * or null for no card at all (nothing worth showing). `onEnter` runs when the pointer arrives on an item (to start a read).
 * The card is hidden from screen readers and never takes the pointer. `delayMs`: how long the pointer rests on an item before
 * the card shows (none: at once). `widthOf`: the card's width for an item, in px, when the usual one does not suit it.
 */
export function useFollowCard<T>({
  keyOf,
  render,
  onEnter,
  testId,
  delayMs = 0,
  widthOf,
}: {
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode | null;
  onEnter?: (item: T) => void;
  testId: string;
  delayMs?: number;
  widthOf?: (item: T) => number;
}) {
  const [hover, setHover] = useState<{ item: T; x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null);
  // The item the pointer rests on while its delay runs, and where the pointer is now.
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);

  useEffect(
    () => () => {
      if (waiting.current) clearTimeout(waiting.current.timer);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const bind = useCallback(
    (item: T) => {
      const key = keyOf(item);
      return {
        onPointerEnter: (e: ReactPointerEvent) => {
          if (e.pointerType !== "mouse") return;
          onEnter?.(item);
          if (waiting.current) clearTimeout(waiting.current.timer);
          waiting.current = null;
          if (!delayMs) return setHover({ item, x: e.clientX, y: e.clientY });
          const timer = setTimeout(() => {
            const at = waiting.current;
            waiting.current = null;
            if (at) setHover({ item, x: at.x, y: at.y });
          }, delayMs);
          waiting.current = { timer, x: e.clientX, y: e.clientY };
        },
        onPointerMove: (e: ReactPointerEvent) => {
          if (e.pointerType !== "mouse") return;
          const { clientX: x, clientY: y } = e;
          if (waiting.current) {
            waiting.current.x = x;
            waiting.current.y = y;
            return;
          }
          // One position per frame, however fast the pointer moves.
          if (frame.current !== null) cancelAnimationFrame(frame.current);
          frame.current = requestAnimationFrame(() => {
            frame.current = null;
            setHover((h) => (h && keyOf(h.item) === key ? { ...h, x, y } : { item, x, y }));
          });
        },
        onPointerLeave: () => {
          if (waiting.current) clearTimeout(waiting.current.timer);
          waiting.current = null;
          if (frame.current !== null) cancelAnimationFrame(frame.current);
          frame.current = null;
          setHover((h) => (h && keyOf(h.item) === key ? null : h));
        },
      };
    },
    [keyOf, onEnter, delayMs],
  );

  const content = hover ? render(hover.item) : null;
  const card = hover && content ? <FollowCard x={hover.x} y={hover.y} testId={testId} width={widthOf?.(hover.item) ?? CARD_MAX_WIDTH}>{content}</FollowCard> : null;
  return { bind, card };
}

function FollowCard({ x, y, testId, width: cardWidth, children }: { x: number; y: number; testId: string; width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Beside the pointer, flipped to the other side when it would leave the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let left = x + OFFSET;
    let top = y + OFFSET;
    if (left + width > window.innerWidth - EDGE) left = Math.max(EDGE, x - OFFSET - width);
    if (top + height > window.innerHeight - EDGE) top = Math.max(EDGE, y - OFFSET - height);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = "visible";
  });
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      data-testid={testId}
      aria-hidden
      className="pointer-events-none fixed z-50 rounded-md border border-slate-300 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900"
      style={{ left: 0, top: 0, visibility: "hidden", width: `min(${cardWidth}px, calc(100vw - ${EDGE * 2}px))` }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** The card's top line: the device's name, and the profile drawing it. */
export function FollowCardHeader({ name, detail }: { name: string; detail: string }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2 px-0.5 text-xs">
      <span className="font-semibold text-slate-800 dark:text-slate-100">{name}</span>
      <span className="truncate text-slate-500 dark:text-slate-400">{detail}</span>
    </div>
  );
}

/** The card's bottom line. */
export function FollowCardNote({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 px-0.5 text-xs text-slate-600 dark:text-slate-400">{children}</p>;
}

/** A profile's plain picture (no ports to color), at its own proportions. */
export function FollowCardPicture({ url, width, height }: { url: string; width: number; height: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the admin's own picture, served by the API
    <img src={url} width={width} height={height} alt="" className="h-auto max-h-64 w-full rounded-sm object-contain" draggable={false} />
  );
}
