import { z } from "zod";

/**
 * The cards on an infra host's detail page that a person can move, resize and hide (`/monitoring/infra/[id]`). One
 * arrangement per person, shared by every host: a host that lacks a card's data simply leaves it out, and the saved
 * place of a card the host does not show is kept for the hosts that do. Hiding a card never changes what is collected
 * or alerted on. Ids are stored, so never rename one.
 */
export interface HostCardDef {
  id: string;
  title: string;
  /** Columns of 12 it takes when the person has not resized it. */
  defaultW: number;
  /** Smallest width (columns) the person can resize it to. */
  minW: number;
  /** Set on cards whose content grows: the person can have it scroll inside. The value is where it starts. */
  scroll?: "on" | "off";
}

export const HOST_GRID_COLS = 12;
/** Rows a scrolling card that was never resized grows to before it scrolls. */
export const HOST_SCROLL_ROWS = 10;

/** In the order they appear on a host that never was arranged. */
export const HOST_CARDS: readonly HostCardDef[] = [
  { id: "gauge.cpu", title: "CPU gauge", defaultW: 3, minW: 2 },
  { id: "gauge.memory", title: "Memory gauge", defaultW: 3, minW: 2 },
  { id: "gauge.disk", title: "Disk gauge", defaultW: 3, minW: 2 },
  { id: "stat.last_poll", title: "Last poll", defaultW: 3, minW: 2 },
  { id: "chart.cpu", title: "CPU history", defaultW: 4, minW: 3 },
  { id: "chart.memory", title: "Memory history", defaultW: 4, minW: 3 },
  { id: "chart.disk", title: "Disk history", defaultW: 4, minW: 3 },
  { id: "chart.load", title: "Load average history", defaultW: 6, minW: 3 },
  { id: "chart.temperature", title: "Temperature history", defaultW: 6, minW: 3 },
  { id: "chart.network", title: "Network throughput history", defaultW: 6, minW: 3 },
  { id: "chart.disk_io", title: "Disk I/O history", defaultW: 6, minW: 3 },
  { id: "stat.load", title: "Load (1m)", defaultW: 3, minW: 2 },
  { id: "stat.uptime", title: "Uptime", defaultW: 3, minW: 2 },
  { id: "stat.processes", title: "Processes", defaultW: 3, minW: 2 },
  { id: "stat.temperature", title: "Temperature", defaultW: 3, minW: 2 },
  { id: "quorum", title: "Cluster quorum", defaultW: 12, minW: 3 },
  { id: "updates", title: "OS updates", defaultW: 12, minW: 4, scroll: "off" },
  { id: "filesystems", title: "Filesystems", defaultW: 6, minW: 4, scroll: "off" },
  { id: "interfaces", title: "Network interfaces", defaultW: 6, minW: 4, scroll: "off" },
  { id: "services.watched", title: "Services", defaultW: 6, minW: 4, scroll: "off" },
  { id: "containers", title: "Containers", defaultW: 12, minW: 4, scroll: "off" },
  { id: "pve.nodes", title: "Nodes", defaultW: 6, minW: 4, scroll: "off" },
  { id: "pve.guests", title: "Guests", defaultW: 6, minW: 4, scroll: "off" },
  { id: "pve.storage", title: "Storage pools", defaultW: 6, minW: 4, scroll: "off" },
  { id: "services.monitors", title: "Service monitors", defaultW: 12, minW: 4, scroll: "off" },
  { id: "alerts", title: "Alert history", defaultW: 12, minW: 4, scroll: "on" },
];

export const HOST_CARD_IDS: readonly string[] = HOST_CARDS.map((c) => c.id);

export function findHostCard(id: string): HostCardDef | undefined {
  return HOST_CARDS.find((c) => c.id === id);
}

/** Whether a card scrolls inside: always once resized, else as the person chose or as the card starts. */
export function hostCardScrolls(id: string, place: { h: number | null; scroll?: boolean }): boolean {
  return place.h !== null || (place.scroll ?? findHostCard(id)?.scroll === "on");
}

/**
 * Where one card sits. `h` is rows of the 20 px grid (12 px between) once the card was resized, and it then scrolls inside.
 * While `h` is null the card follows its content: all of it, or up to `HOST_SCROLL_ROWS` when it scrolls. `scroll` is the
 * person's choice for that; left out, the card's own default applies.
 */
export const hostCardPlacementSchema = z.object({
  id: z.string().min(1).max(64),
  x: z.number().int().min(0).max(HOST_GRID_COLS - 1),
  y: z.number().int().min(0).max(1000),
  w: z.number().int().min(1).max(HOST_GRID_COLS),
  h: z.number().int().min(1).max(500).nullable(),
  scroll: z.boolean().optional(),
});
export type HostCardPlacement = z.infer<typeof hostCardPlacementSchema>;

export const hostLayoutSchema = z.object({
  cards: z.array(hostCardPlacementSchema).max(100),
  hidden: z.array(z.string().min(1).max(64)).max(100),
});
export type HostLayout = z.infer<typeof hostLayoutSchema>;

export const EMPTY_HOST_LAYOUT: HostLayout = { cards: [], hidden: [] };

/**
 * Keeps only known cards, once each, widths inside the card's limits and inside the grid; a card both placed and hidden
 * is hidden. Unknown ids are dropped (a card removed from the catalogue must not break a saved layout).
 */
export function cleanHostLayout(input: HostLayout): HostLayout {
  const seen = new Set<string>();
  const cards: HostCardPlacement[] = [];
  for (const c of input.cards) {
    const def = findHostCard(c.id);
    if (!def || seen.has(c.id)) continue;
    seen.add(c.id);
    const w = Math.max(def.minW, Math.min(HOST_GRID_COLS, c.w));
    cards.push({ ...c, w, x: Math.min(c.x, HOST_GRID_COLS - w) });
  }
  const hidden = [...new Set(input.hidden.filter((id) => findHostCard(id)))];
  return { cards: cards.filter((c) => !hidden.includes(c.id)), hidden };
}

/**
 * First places for cards that have none: left to right, wrapping at 12 columns, below everything placed. `widths` overrides
 * a card's default width (the page widens three stat boxes to four when there is no temperature box).
 */
export function placeNewCards(
  ids: readonly string[],
  placed: readonly HostCardPlacement[],
  widths: Readonly<Record<string, number>> = {},
): HostCardPlacement[] {
  let y = placed.reduce((m, p) => Math.max(m, p.y + 1), 0);
  let x = 0;
  const out: HostCardPlacement[] = [];
  for (const id of ids) {
    const def = findHostCard(id);
    if (!def) continue;
    const w = Math.max(def.minW, Math.min(HOST_GRID_COLS, widths[id] ?? def.defaultW));
    if (x + w > HOST_GRID_COLS) {
      x = 0;
      y += 1;
    }
    out.push({ id, x, y, w, h: null });
    x += w;
  }
  return out;
}
