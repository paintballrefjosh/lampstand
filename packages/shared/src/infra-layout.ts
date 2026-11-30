import { z } from "zod";

/**
 * The infra host page's cards: where each person has put them and whether they are hidden.
 * One layout per person, shared by every host. Columns follow the 12-column grid the home tiles use.
 *
 * Layout rules (pure, unit-tested in infra-layout.test.ts):
 * - A card a host has no data for is left out of the arrangement; its saved entry is not touched, so
 *   it keeps its place when a host that has the data is shown.
 * - Cards are packed in reading order (top to bottom, left to right) with no holes, so gaps close.
 * - A card unknown to a saved layout (added later) is placed after the saved cards, at its default size.
 * - Hiding is presentation only: what is collected and alerted on never depends on it.
 */

export const INFRA_LAYOUT_COLS = 12;
export const INFRA_LAYOUT_MAX_H = 40;
export const INFRA_LAYOUT_MAX_CARDS = 40;

export interface InfraCardDef {
  id: string;
  title: string;
  defaultW: number;
  defaultH: number;
  minW: number;
  minH: number;
}

/** Every card the host page can show, in its default reading order. */
export const INFRA_CARDS: readonly InfraCardDef[] = [
  { id: "headline", title: "Current", defaultW: 12, defaultH: 3, minW: 4, minH: 2 },
  { id: "history.cpu", title: "CPU %", defaultW: 4, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.memory", title: "Memory %", defaultW: 4, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.disk", title: "Disk % (max)", defaultW: 4, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.load", title: "Load average", defaultW: 6, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.temp", title: "Temperature", defaultW: 6, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.net", title: "Network throughput (recent)", defaultW: 6, defaultH: 5, minW: 3, minH: 3 },
  { id: "history.diskio", title: "Disk I/O (recent)", defaultW: 6, defaultH: 5, minW: 3, minH: 3 },
  { id: "system", title: "System", defaultW: 12, defaultH: 3, minW: 4, minH: 3 },
  { id: "updates", title: "OS updates", defaultW: 12, defaultH: 4, minW: 4, minH: 2 },
  { id: "filesystems", title: "Filesystems", defaultW: 6, defaultH: 5, minW: 3, minH: 2 },
  { id: "interfaces", title: "Network interfaces", defaultW: 6, defaultH: 5, minW: 3, minH: 2 },
  { id: "services", title: "Services", defaultW: 12, defaultH: 4, minW: 3, minH: 2 },
  { id: "docker", title: "Containers", defaultW: 12, defaultH: 6, minW: 4, minH: 2 },
  { id: "proxmox.nodes", title: "Nodes", defaultW: 6, defaultH: 5, minW: 3, minH: 2 },
  { id: "proxmox.guests", title: "Guests", defaultW: 6, defaultH: 5, minW: 3, minH: 2 },
  { id: "proxmox.storage", title: "Storage pools", defaultW: 12, defaultH: 4, minW: 4, minH: 2 },
  { id: "alerts", title: "Alert history", defaultW: 12, defaultH: 5, minW: 4, minH: 2 },
];

export function infraCardDef(id: string): InfraCardDef | undefined {
  return INFRA_CARDS.find((c) => c.id === id);
}

/** One saved card. `hidden` cards keep their place so they return where they were. */
export interface InfraCardPlacement {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hidden?: boolean;
}

/** A card that is on screen, with its packed position. */
export interface PackedCard {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const infraLayoutCardSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9.]*$/).max(40),
    x: z.number().int().min(0).max(INFRA_LAYOUT_COLS - 1),
    y: z.number().int().min(0).max(1000),
    w: z.number().int().min(1).max(INFRA_LAYOUT_COLS),
    h: z.number().int().min(1).max(INFRA_LAYOUT_MAX_H),
    hidden: z.boolean().optional(),
  })
  .refine((c) => c.x + c.w <= INFRA_LAYOUT_COLS, { message: "a card runs past the last column" });

/** PUT body for the caller's own infra host layout. Bounded: at most 40 cards, each id once. */
export const infraLayoutSchema = z.object({
  layout: z
    .array(infraLayoutCardSchema)
    .max(INFRA_LAYOUT_MAX_CARDS)
    .refine((list) => new Set(list.map((c) => c.id)).size === list.length, { message: "card ids must be unique" }),
});
export type InfraLayoutInput = z.infer<typeof infraLayoutSchema>;

function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

/**
 * Packs cards in the order given: each goes to the first row and column where it fits. Applying it to a
 * packed list returns the same list, so repeated passes are stable.
 */
export function packOrdered(items: readonly { id: string; w: number; h: number }[]): PackedCard[] {
  const rows: Uint8Array[] = [];
  const free = (x: number, y: number, w: number, h: number): boolean => {
    for (let yy = y; yy < y + h; yy++) {
      const row = rows[yy];
      if (!row) continue;
      for (let xx = x; xx < x + w; xx++) if (row[xx]) return false;
    }
    return true;
  };
  const mark = (x: number, y: number, w: number, h: number): void => {
    for (let yy = y; yy < y + h; yy++) {
      const row = rows[yy] ?? new Uint8Array(INFRA_LAYOUT_COLS);
      rows[yy] = row;
      for (let xx = x; xx < x + w; xx++) row[xx] = 1;
    }
  };
  const out: PackedCard[] = [];
  for (const it of items) {
    const w = clampInt(it.w, 1, INFRA_LAYOUT_COLS);
    const h = clampInt(it.h, 1, INFRA_LAYOUT_MAX_H);
    let placed = false;
    for (let y = 0; !placed; y++) {
      for (let x = 0; x + w <= INFRA_LAYOUT_COLS; x++) {
        if (free(x, y, w, h)) {
          mark(x, y, w, h);
          out.push({ id: it.id, x, y, w, h });
          placed = true;
          break;
        }
      }
    }
  }
  return out;
}

/** Sorts cards into reading order (top, then left), then packs them. Used after a drag. */
export function packByPosition(items: readonly PackedCard[]): PackedCard[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  return packOrdered(sorted);
}

/**
 * The arrangement a host shows for a saved layout. `present` lists the cards this host has data for, in
 * any order. Returns the packed cards that are on screen (reading order) and the present cards that are hidden.
 */
export function arrangeInfraCards(
  stored: readonly InfraCardPlacement[],
  present: readonly string[],
): { visible: PackedCard[]; hidden: string[] } {
  const presentSet = new Set(present);
  const byId = new Map(stored.map((s) => [s.id, s]));
  const hidden: string[] = [];
  const candidates: { card: PackedCard; isNew: boolean; idx: number }[] = [];
  INFRA_CARDS.forEach((def, idx) => {
    if (!presentSet.has(def.id)) return;
    const s = byId.get(def.id);
    if (s?.hidden) {
      hidden.push(def.id);
      return;
    }
    candidates.push({
      card: {
        id: def.id,
        x: s?.x ?? 0,
        y: s?.y ?? 0,
        w: clampInt(s?.w ?? def.defaultW, def.minW, INFRA_LAYOUT_COLS),
        h: clampInt(s?.h ?? def.defaultH, def.minH, INFRA_LAYOUT_MAX_H),
      },
      isNew: !s,
      idx,
    });
  });
  candidates.sort(
    (a, b) =>
      Number(a.isNew) - Number(b.isNew) ||
      a.card.y - b.card.y ||
      a.card.x - b.card.x ||
      a.idx - b.idx,
  );
  return { visible: packOrdered(candidates.map((c) => c.card)), hidden };
}

/**
 * The layout to save after the person changed what this host shows. Cards this host shows or hides take
 * the new arrangement; every other saved card (one this host has no data for) keeps its entry unchanged.
 */
export function storeArrangement(
  stored: readonly InfraCardPlacement[],
  visible: readonly PackedCard[],
  hidden: readonly string[],
): InfraCardPlacement[] {
  const byId = new Map(stored.map((s) => [s.id, s]));
  const touched = new Set([...visible.map((v) => v.id), ...hidden]);
  const keep = stored.filter((s) => !touched.has(s.id));
  const shown: InfraCardPlacement[] = visible.map((v) => ({ id: v.id, x: v.x, y: v.y, w: v.w, h: v.h, hidden: false }));
  const hiddenEntries: InfraCardPlacement[] = hidden.map((id) => {
    const def = infraCardDef(id);
    const s = byId.get(id);
    return {
      id,
      x: s?.x ?? 0,
      y: s?.y ?? 0,
      w: s?.w ?? def?.defaultW ?? INFRA_LAYOUT_COLS,
      h: s?.h ?? def?.defaultH ?? 3,
      hidden: true,
    };
  });
  return [...keep, ...shown, ...hiddenEntries];
}

/** Moves a visible card one place earlier (delta -1) or later (+1) in reading order. Null at the ends. */
export function moveInOrder(visible: readonly PackedCard[], id: string, delta: -1 | 1): PackedCard[] | null {
  const i = visible.findIndex((v) => v.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= visible.length) return null;
  const order = [...visible];
  [order[i], order[j]] = [order[j]!, order[i]!];
  return packOrdered(order);
}

/** Changes a visible card's width or height by whole columns or rows, within its minimum. Null when nothing changes. */
export function resizeCard(
  visible: readonly PackedCard[],
  id: string,
  dw: number,
  dh: number,
): PackedCard[] | null {
  const def = infraCardDef(id);
  const i = visible.findIndex((v) => v.id === id);
  if (!def || i < 0) return null;
  const cur = visible[i]!;
  const w = clampInt(cur.w + dw, def.minW, INFRA_LAYOUT_COLS);
  const h = clampInt(cur.h + dh, def.minH, INFRA_LAYOUT_MAX_H);
  if (w === cur.w && h === cur.h) return null;
  return packOrdered(visible.map((v, k) => (k === i ? { id: v.id, w, h } : v)));
}

/** The saved layout as the server stores it, for the default arrangement of a host (used by tests and resets). */
export function defaultInfraLayout(present: readonly string[]): PackedCard[] {
  return arrangeInfraCards([], present).visible;
}
