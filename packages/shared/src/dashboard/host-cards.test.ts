import { describe, expect, it } from "vitest";
import { HOST_CARDS, HOST_CARD_IDS, cleanHostLayout, hostCardScrolls, hostLayoutSchema, placeNewCards } from "./host-cards";

describe("host page cards", () => {
  it("has unique ids and sizes that fit the 12-column grid", () => {
    expect(new Set(HOST_CARD_IDS).size).toBe(HOST_CARDS.length);
    for (const c of HOST_CARDS) {
      expect(c.minW).toBeGreaterThanOrEqual(1);
      expect(c.defaultW).toBeGreaterThanOrEqual(c.minW);
      expect(c.defaultW).toBeLessThanOrEqual(12);
    }
  });

  it("cleans a saved layout: unknown and repeated cards dropped, width and column kept inside the grid, hidden wins", () => {
    const out = cleanHostLayout({
      cards: [
        { id: "filesystems", x: 10, y: 0, w: 6, h: null },
        { id: "filesystems", x: 0, y: 1, w: 6, h: null },
        { id: "gone.card", x: 0, y: 0, w: 3, h: null },
        { id: "alerts", x: 0, y: 2, w: 1, h: 4 },
        { id: "interfaces", x: 0, y: 3, w: 6, h: null },
      ],
      hidden: ["interfaces", "gone.card", "interfaces"],
    });
    expect(out.cards.map((c) => c.id)).toEqual(["filesystems", "alerts"]);
    expect(out.cards[0]).toMatchObject({ x: 6, w: 6 });
    expect(out.cards[1]!.w).toBe(4);
    expect(out.hidden).toEqual(["interfaces"]);
  });

  it("scrolls alerts unless switched off, other lists only when asked, and a resized card always; the choice is saved", () => {
    expect(hostCardScrolls("alerts", { h: null })).toBe(true);
    expect(hostCardScrolls("alerts", { h: null, scroll: false })).toBe(false);
    expect(hostCardScrolls("filesystems", { h: null })).toBe(false);
    expect(hostCardScrolls("filesystems", { h: null, scroll: true })).toBe(true);
    expect(hostCardScrolls("filesystems", { h: 8 })).toBe(true);
    const doc = hostLayoutSchema.parse({ cards: [{ id: "alerts", x: 0, y: 0, w: 12, h: null, scroll: false }], hidden: [] });
    expect(cleanHostLayout(doc).cards[0]!.scroll).toBe(false);
  });

  it("places cards without a place left to right, wrapping, below what is placed", () => {
    const out = placeNewCards(["gauge.cpu", "gauge.memory", "gauge.disk", "stat.last_poll", "updates"], [{ id: "alerts", x: 0, y: 4, w: 12, h: null }]);
    expect(out.map((p) => [p.x, p.y, p.w])).toEqual([[0, 5, 3], [3, 5, 3], [6, 5, 3], [9, 5, 3], [0, 6, 12]]);
    expect(placeNewCards(["stat.load", "stat.uptime", "stat.processes"], [], { "stat.load": 4, "stat.uptime": 4, "stat.processes": 4 }).map((p) => p.x)).toEqual([0, 4, 8]);
  });
});
