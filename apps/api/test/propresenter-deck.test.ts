import { describe, expect, it } from "vitest";
import { propresenterDeck, propresenterSlideIndex } from "@lampstand/shared";

describe("propresenterDeck", () => {
  const group = (uuid: string, name: string, texts: string[]) => ({ uuid, name, color: { red: 0, green: 0.5, blue: 1, alpha: 1 }, slides: texts.map((text) => ({ text, label: "", enabled: true })) });
  const body = (current: string) => ({
    presentation: {
      id: { uuid: "60693093-3b0d-4356-9ce0-8a5430f4055b", name: "Battle Belongs" },
      groups: [group("v", "Verse", ["v1", "v2"]), group("c", "Chorus", ["c1"])],
      arrangements: [{ id: { uuid: "a1", name: "NP Youth" }, groups: ["c", "v", "c"] }],
      current_arrangement: current,
      total_cues: 3,
    },
  });
  it("numbers the cues along the current arrangement, repeats included", () => {
    const d = propresenterDeck(body("a1"))!;
    expect(d.arrangement).toBe("NP Youth");
    expect(d.cues.map((c) => [c.index, c.text, c.groupStart])).toEqual([[0, "c1", true], [1, "v1", true], [2, "v2", false], [3, "c1", true]]);
    expect(d.cues[0]!.color).toBe("#0080ff");
  });
  it("uses the presentation's own order with no arrangement, and changes version with the words", () => {
    const d = propresenterDeck(body(""))!;
    expect(d.arrangement).toBeNull();
    expect(d.cues.map((c) => c.text)).toEqual(["v1", "v2", "c1"]);
    expect(d.version).not.toBe(propresenterDeck(body("a1"))!.version);
  });
  // As seen on 21.4.2: the playlist plays "NP Youth" while the presentation's current arrangement is listed with no groups.
  it("follows the playlist item's arrangement when ProPresenter counts its slides, and keeps the pictures' own numbers", () => {
    const active = body("empty");
    active.presentation.arrangements.push({ id: { uuid: "empty", name: "" }, groups: [] });
    const index = { presentation_index: { index: 0, total_cues: 4, presentation_id: { uuid: active.presentation.id.uuid } } };
    const playlist = { presentation: { playlist_item: { presentation_info: { presentation_uuid: active.presentation.id.uuid, arrangement_uuid: "a1" } } } };
    const d = propresenterDeck(active, index, playlist)!;
    expect(d.arrangement).toBe("NP Youth");
    expect(d.cues.map((c) => [c.text, c.thumbnail])).toEqual([["c1", 2], ["v1", 0], ["v2", 1], ["c1", 2]]);
    // Counted as the presentation's own order: not the playlist's arrangement after all.
    expect(propresenterDeck(active, { presentation_index: { ...index.presentation_index, total_cues: 3 } }, playlist)!.cues.map((c) => c.text)).toEqual(["v1", "v2", "c1"]);
    // An empty arrangement and nothing else to go on still lists the slides.
    expect(propresenterDeck(active)!.cues).toHaveLength(3);
  });
  it("is null when nothing is active", () => {
    expect(propresenterDeck({ presentation: null })).toBeNull();
    expect(propresenterSlideIndex({ presentation_index: null })).toEqual({ presentationUuid: null, index: null, totalCues: null });
    expect(propresenterSlideIndex({ presentation_index: { index: 1, total_cues: 39, presentation_id: { uuid: "u" } } })).toEqual({ presentationUuid: "u", index: 1, totalCues: 39 });
  });
});

import { flattenPlaylists, propresenterActivePlaylist, propresenterItemDeck, propresenterPlaylist, propresenterPlaylists } from "@lampstand/shared";

/** The playlist readers, on JSON written in the shape of ProPresenter's published API (not captured from a running ProPresenter). */
describe("propresenter playlists", () => {
  const U = "60693093-3b0d-4356-9ce0-8a5430f4055b";
  const tree = [
    { id: { uuid: "f1", name: "Sundays", index: 0 }, field_type: "group", children: [{ id: { uuid: "p1", name: "Morning", index: 0 }, field_type: "playlist", children: [] }] },
    { id: { uuid: "p2", name: "Youth", index: 1 }, field_type: "playlist" },
    { nonsense: true },
  ];
  it("lists folders and playlists, and flattens with the folder in the name", () => {
    const nodes = propresenterPlaylists(tree);
    expect(nodes.map((n) => [n.name, n.folder])).toEqual([["Sundays", true], ["Youth", false]]);
    expect(flattenPlaylists(nodes)).toEqual([{ uuid: "p1", name: "Sundays / Morning" }, { uuid: "p2", name: "Youth" }]);
    expect(propresenterPlaylists("x")).toEqual([]);
  });
  it("reads items in order: headers with a color, presentations with their arrangement, media and audio", () => {
    const pl = propresenterPlaylist({
      id: { uuid: "p1", name: "Morning" },
      items: [
        { id: { uuid: "i0", name: "Welcome", index: 0 }, type: "header", header_color: { red: 1, green: 0, blue: 0 } },
        { id: { uuid: "i1", name: "Battle Belongs", index: 1 }, type: "presentation", presentation_info: { presentation_uuid: U, arrangement_uuid: "a1", arrangement_name: "NP Youth" } },
        { id: { uuid: "i2", name: "Loop", index: 2 }, type: "video", is_hidden: true, duration: 12 },
        { id: { uuid: "i3", name: "Bed", index: 3 }, type: "audio" },
        { id: { uuid: "i4", name: "?", index: 4 }, type: "weird" },
      ],
    })!;
    expect(pl.items.map((i) => [i.kind, i.hidden])).toEqual([["header", false], ["presentation", false], ["media", true], ["audio", false], ["other", false]]);
    expect(pl.items[0]!.color).toBe("#ff0000");
    expect(pl.items[1]).toMatchObject({ presentationUuid: U, arrangementUuid: "a1", arrangementName: "NP Youth" });
    expect(pl.items[2]!.duration).toBe(12);
    expect(propresenterPlaylist({ id: { uuid: "p" } })).toBeNull();
  });
  it("says which item is playing, and nothing when ProPresenter is not in a playlist", () => {
    expect(propresenterActivePlaylist({ presentation: { playlist: { id: { uuid: "p1", name: "Morning" } }, playlist_item: { id: { uuid: "i1", name: "x", index: 1 } } } })).toEqual({ playlistUuid: "p1", itemUuid: "i1", itemIndex: 1 });
    expect(propresenterActivePlaylist({ presentation: null })).toEqual({ playlistUuid: null, itemUuid: null, itemIndex: null });
  });
  it("lists an item's slides in the item's arrangement, not the presentation's", () => {
    const g = (uuid: string, name: string, texts: string[]) => ({ uuid, name, color: null, slides: texts.map((text) => ({ text, label: "", enabled: true })) });
    const presentation = { presentation: { id: { uuid: U, name: "Song" }, groups: [g("v", "Verse", ["v1"]), g("c", "Chorus", ["c1"])], arrangements: [{ id: { uuid: "a1", name: "Youth" }, groups: ["c", "v"] }], current_arrangement: "" } };
    const d = propresenterItemDeck(presentation, { presentationUuid: U, arrangementUuid: "a1" }, "Morning")!;
    expect(d.arrangement).toBe("Youth");
    expect(d.cues.map((c) => c.text)).toEqual(["c1", "v1"]);
    expect(propresenterItemDeck(presentation, { presentationUuid: U, arrangementUuid: null }, "Morning")!.cues.map((c) => c.text)).toEqual(["v1", "c1"]);
  });
});
