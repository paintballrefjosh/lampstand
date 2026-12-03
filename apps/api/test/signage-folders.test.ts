import { describe, expect, it } from "vitest";
import { SIGNAGE_FOLDER_LIMITS, expandSignagePlaylistItems, signageFolderMedia, signageFolderPath, signageFolderProblem, signagePlaylistItemInputSchema } from "@lampstand/shared";

const folders = [
  { id: "x", name: "Christmas", parentId: null },
  { id: "x10", name: "Week 10", parentId: "x" },
  { id: "x2", name: "Week 2", parentId: "x" },
  { id: "o", name: "Other", parentId: null },
];
const file = (id: string, name: string, folderId: string | null, kind = "image") => ({ id, name, folderId, kind });
const media = [file("a", "10 tree", "x"), file("b", "2 star", "x"), file("c", "late", "x10"), file("d", "early", "x2", "video"), file("e", "elsewhere", "o"), file("f", "loose", null)];
const item = (over: object) => ({ mediaId: null, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null, ...over });

describe("signage media folders", () => {
  it("plays a folder's own files, then each subfolder's, with numbers in number order", () => {
    expect(signageFolderMedia("x", folders, media).map((m) => m.id)).toEqual(["b", "a", "d", "c"]);
    expect(signageFolderPath("x2", folders)).toBe("Christmas / Week 2");
  });

  it("expands a folder item in place; its time is for pictures only, its switch and dates for everything", () => {
    const out = expandSignagePlaylistItems([item({ mediaId: "f" }), item({ folderId: "x", durationS: 5, enabled: false, validFrom: "2026-12-01" })], folders, media);
    expect(out.map((i) => i.mediaId)).toEqual(["f", "b", "a", "d", "c"]);
    expect(out.map((i) => i.durationS)).toEqual([null, 5, 5, null, 5]);
    expect(out.slice(1).every((i) => !i.enabled && i.validFrom === "2026-12-01")).toBe(true);
    expect(expandSignagePlaylistItems([item({ folderId: "gone" }), item({})], folders, media)).toEqual([]);
  });

  it("refuses a loop, a name already taken beside it, a missing parent and too deep a tree", () => {
    expect(signageFolderProblem({ id: "x", name: "Christmas", parentId: "x2" }, folders)).toMatch(/into itself/);
    expect(signageFolderProblem({ id: null, name: "week 2", parentId: "x" }, folders)).toMatch(/already a folder/);
    expect(signageFolderProblem({ id: null, name: "Week 2", parentId: null }, folders)).toBeNull();
    expect(signageFolderProblem({ id: null, name: "n", parentId: "gone" }, folders)).toMatch(/no longer exists/);
    const deep = Array.from({ length: SIGNAGE_FOLDER_LIMITS.maxDepth }, (_, i) => ({ id: `d${i}`, name: `d${i}`, parentId: i ? `d${i - 1}` : null }));
    expect(signageFolderProblem({ id: null, name: "n", parentId: deep.at(-1)!.id }, deep)).toMatch(/deep/);
    // Moving a folder counts what is inside it.
    expect(signageFolderProblem({ id: "x", name: "Christmas", parentId: deep.at(-2)!.id }, [...folders, ...deep])).toMatch(/deep/);
    expect(signageFolderProblem({ id: "x", name: "Christmas", parentId: "o" }, folders)).toBeNull();
  });

  it("a playlist item names a file or a folder, never both or neither", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(signagePlaylistItemInputSchema.safeParse({ mediaId: id }).success).toBe(true);
    expect(signagePlaylistItemInputSchema.safeParse({ folderId: id }).success).toBe(true);
    expect(signagePlaylistItemInputSchema.safeParse({ mediaId: id, folderId: id }).success).toBe(false);
    expect(signagePlaylistItemInputSchema.safeParse({}).success).toBe(false);
  });
});
