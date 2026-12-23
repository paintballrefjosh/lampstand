import { describe, expect, it } from "vitest";
import {
  SIGNAGE_NO_WRITE,
  SIGNAGE_WRITE_ALL,
  mayChangeInSignageFolder,
  mayChangeSignageEntry,
  mayChangeSignageFolder,
  mayChangeSignageTarget,
  permissionsFor,
  signageWriteScope,
} from "@lampstand/shared";

const now = {
  screenIds: ["lobby", "youth", "hall"],
  groupIds: ["kids", "all-halls"],
  members: [
    { screenId: "youth", groupId: "kids" },
    { screenId: "hall", groupId: "all-halls" },
  ],
  playlistFolders: [
    { id: "p-youth", name: "Youth", parentId: null },
    { id: "p-camp", name: "Camp", parentId: "p-youth" },
    { id: "p-main", name: "Main", parentId: null },
  ],
  mediaFolders: [{ id: "m-youth", name: "Youth", parentId: null }],
};

describe("signage areas", () => {
  const scope = signageWriteScope([{ type: "screen_group", id: "kids" }, { type: "playlist_folder", id: "p-youth" }, { type: "screen", id: "gone" }], now);

  it("a group covers its screens, a folder covers its subfolders, and what is gone covers nothing", () => {
    expect(scope).toEqual({ all: false, screens: ["youth"], screenGroups: ["kids"], playlistFolders: ["p-youth", "p-camp"], mediaFolders: [] });
  });

  it("an entry needs every one of its screens; all screens needs full access", () => {
    const youth = { targetType: "screen", targetId: "youth" };
    expect(mayChangeSignageEntry(scope, [youth, { targetType: "group", targetId: "kids" }])).toBe(true);
    expect(mayChangeSignageEntry(scope, [youth, { targetType: "screen", targetId: "lobby" }])).toBe(false);
    expect(mayChangeSignageEntry(scope, [])).toBe(false);
    expect(mayChangeSignageTarget(scope, { targetType: "all", targetId: null })).toBe(false);
    expect(mayChangeSignageTarget(SIGNAGE_WRITE_ALL, { targetType: "all", targetId: null })).toBe(true);
  });

  it("holding a group's only screen is not holding the group", () => {
    const one = signageWriteScope([{ type: "screen", id: "youth" }], now);
    expect(mayChangeSignageTarget(one, { targetType: "screen", targetId: "youth" })).toBe(true);
    expect(mayChangeSignageTarget(one, { targetType: "group", targetId: "kids" })).toBe(false);
  });

  it("folders: what is inside may change, the given folder itself and the top level may not", () => {
    expect(mayChangeInSignageFolder(scope, "playlist", "p-camp")).toBe(true);
    expect(mayChangeInSignageFolder(scope, "playlist", null)).toBe(false);
    expect(mayChangeInSignageFolder(scope, "playlist", "p-main")).toBe(false);
    expect(mayChangeInSignageFolder(scope, "media", "p-youth")).toBe(false);
    expect(mayChangeSignageFolder(scope, "playlist", { parentId: "p-youth" })).toBe(true);
    expect(mayChangeSignageFolder(scope, "playlist", { parentId: null })).toBe(false);
    expect(mayChangeInSignageFolder(SIGNAGE_NO_WRITE, "media", "m-youth")).toBe(false);
  });

  it("moderators hold the area permission everywhere, viewers do not hold it by tier", () => {
    expect(permissionsFor("signage", "moderator")).toContain("signage:write:area");
    expect(permissionsFor("signage", "user")).not.toContain("signage:write:area");
  });
});
