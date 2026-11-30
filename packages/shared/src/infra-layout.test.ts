import { describe, expect, it } from "vitest";
import {
  arrangeInfraCards,
  defaultInfraLayout,
  infraLayoutSchema,
  moveInOrder,
  packByPosition,
  packOrdered,
  resizeCard,
  storeArrangement,
  type PackedCard,
} from "./infra-layout";

const noHoles = (cards: readonly PackedCard[]) => {
  // Every covered cell is in a row that starts at the top or is covered above: cells never float.
  const cells = new Set<string>();
  for (const c of cards) for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) cells.add(`${x},${y}`);
  for (const c of cards) {
    if (c.y === 0) continue;
    // the card must sit directly on something (a card above it, or the card's own top row is covered)
    let supported = false;
    for (let x = c.x; x < c.x + c.w; x++) if (cells.has(`${x},${c.y - 1}`)) supported = true;
    expect(supported).toBe(true);
  }
};

describe("packOrdered", () => {
  it("places cards first-fit in order and never overlaps", () => {
    const out = packOrdered([
      { id: "a", w: 6, h: 2 },
      { id: "b", w: 6, h: 3 },
      { id: "c", w: 12, h: 1 },
    ]);
    expect(out).toEqual([
      { id: "a", x: 0, y: 0, w: 6, h: 2 },
      { id: "b", x: 6, y: 0, w: 6, h: 3 },
      { id: "c", x: 0, y: 3, w: 12, h: 1 },
    ]);
  });

  it("is stable when applied to its own output", () => {
    const first = packOrdered([
      { id: "a", w: 4, h: 2 },
      { id: "b", w: 8, h: 2 },
      { id: "c", w: 4, h: 4 },
      { id: "d", w: 8, h: 1 },
    ]);
    expect(packByPosition(first)).toEqual(first);
  });

  it("closes a horizontal hole left by a card that is not shown", () => {
    const full = arrangeInfraCards([], ["history.cpu", "history.memory", "history.disk", "history.temp", "system"]);
    // without the temperature chart the chart row still has no hole
    const row = full.visible.filter((c) => c.y === 0);
    expect(row.map((c) => c.x)).toEqual([0, 4, 8]);
    const noTemp = arrangeInfraCards([], ["history.load", "history.net", "history.diskio"]);
    expect(noTemp.visible.map((c) => [c.id, c.x, c.y])).toEqual([
      ["history.load", 0, 0],
      ["history.net", 6, 0],
      ["history.diskio", 0, 5],
    ]);
  });
});

describe("arrangeInfraCards", () => {
  it("defaults to a full layout with no holes", () => {
    const ids = [
      "headline", "history.cpu", "history.memory", "history.disk", "history.load", "history.temp",
      "history.net", "history.diskio", "system", "updates", "filesystems", "interfaces", "services", "alerts",
    ];
    const visible = defaultInfraLayout(ids);
    expect(visible).toHaveLength(ids.length);
    noHoles(visible);
  });

  it("leaves out a card with no data and keeps its saved entry", () => {
    const stored = [{ id: "docker", x: 0, y: 9, w: 12, h: 6 }, { id: "headline", x: 0, y: 0, w: 12, h: 3 }];
    const { visible } = arrangeInfraCards(stored, ["headline", "alerts"]);
    expect(visible.map((c) => c.id)).toEqual(["headline", "alerts"]);
    const after = storeArrangement(stored, visible, []);
    expect(after.find((c) => c.id === "docker")).toEqual({ id: "docker", x: 0, y: 9, w: 12, h: 6 });
  });

  it("has no holes in the default layout of a full host", () => {
    // A full Linux host and a full Proxmox host (the page never shows both kinds for one host).
    const linux = [
      "headline", "history.cpu", "history.memory", "history.disk", "history.load", "history.temp", "history.net",
      "history.diskio", "system", "updates", "filesystems", "interfaces", "services", "docker", "alerts",
    ];
    const proxmox = ["headline", "history.cpu", "history.memory", "history.disk", "proxmox.nodes", "proxmox.guests", "proxmox.storage", "alerts"];
    for (const ids of [linux, proxmox]) {
      const visible = defaultInfraLayout(ids);
      expect(visible).toHaveLength(ids.length);
      const rows = Math.max(...visible.map((c) => c.y + c.h));
      // every row of the grid is covered edge to edge by cards
      for (let y = 0; y < rows; y++) {
        const width = visible.filter((c) => c.y <= y && y < c.y + c.h).reduce((n, c) => n + c.w, 0);
        expect(width).toBe(12);
      }
    }
  });

  it("places a card unknown to the saved layout after the saved cards", () => {
    const stored = [{ id: "headline", x: 0, y: 0, w: 12, h: 3 }];
    const { visible } = arrangeInfraCards(stored, ["alerts", "headline"]);
    expect(visible.map((c) => c.id)).toEqual(["headline", "alerts"]);
    expect(visible[1]).toMatchObject({ x: 0, y: 3, w: 12, h: 5 });
  });

  it("returns hidden present cards separately and keeps them out of the grid", () => {
    const stored = [{ id: "alerts", x: 0, y: 0, w: 12, h: 5, hidden: true }];
    const { visible, hidden } = arrangeInfraCards(stored, ["alerts", "headline"]);
    expect(hidden).toEqual(["alerts"]);
    expect(visible.map((c) => c.id)).toEqual(["headline"]);
  });
});

describe("edits", () => {
  const base = arrangeInfraCards([], ["history.cpu", "history.memory", "history.disk"]).visible;

  it("moves a card earlier or later in reading order", () => {
    const moved = moveInOrder(base, "history.disk", -1)!;
    expect(moved.map((c) => c.id)).toEqual(["history.cpu", "history.disk", "history.memory"]);
    expect(moveInOrder(base, "history.cpu", -1)).toBeNull();
  });

  it("resizes within the card's minimum and the grid", () => {
    const wider = resizeCard(base, "history.cpu", 1, 0)!;
    expect(wider.find((c) => c.id === "history.cpu")!.w).toBe(5);
    const narrow = resizeCard(base, "history.cpu", -10, 0)!;
    expect(narrow.find((c) => c.id === "history.cpu")!.w).toBe(3);
    expect(resizeCard(base, "history.cpu", -1, 0)!.find((c) => c.id === "history.cpu")!.w).toBe(3);
    expect(resizeCard(base, "history.cpu", -1, 0)).not.toBeNull();
    expect(resizeCard(base, "history.cpu", 0, -10)!.find((c) => c.id === "history.cpu")!.h).toBe(3);
    expect(resizeCard(base, "unknown.card", 1, 0)).toBeNull();
  });

  it("stores only the cards this host shows or hides", () => {
    const stored = [{ id: "docker", x: 6, y: 2, w: 6, h: 4 }];
    const next = storeArrangement(stored, base, ["alerts"]);
    expect(next.find((c) => c.id === "docker")).toEqual(stored[0]);
    expect(next.find((c) => c.id === "alerts")).toMatchObject({ hidden: true });
  });
});

describe("infraLayoutSchema", () => {
  it("accepts a valid layout", () => {
    expect(infraLayoutSchema.safeParse({ layout: [{ id: "history.cpu", x: 0, y: 0, w: 4, h: 5 }] }).success).toBe(true);
  });

  it("rejects out-of-range, overflowing, duplicate and oversized layouts", () => {
    const card = { id: "system", x: 0, y: 0, w: 12, h: 2 };
    expect(infraLayoutSchema.safeParse({ layout: [{ ...card, x: 1 }] }).success).toBe(false);
    expect(infraLayoutSchema.safeParse({ layout: [{ ...card, w: 13 }] }).success).toBe(false);
    expect(infraLayoutSchema.safeParse({ layout: [{ ...card, h: 41 }] }).success).toBe(false);
    expect(infraLayoutSchema.safeParse({ layout: [{ ...card, id: "Bad Id" }] }).success).toBe(false);
    expect(infraLayoutSchema.safeParse({ layout: [card, card] }).success).toBe(false);
    const many = Array.from({ length: 41 }, (_, i) => ({ id: `card${i}`, x: 0, y: 0, w: 1, h: 1 }));
    expect(infraLayoutSchema.safeParse({ layout: many }).success).toBe(false);
  });
});
