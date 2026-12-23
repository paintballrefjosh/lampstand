import { z } from "zod";
import { signageFolderSubtree, type SignageFolder } from "./folders";

/**
 * Editing for chosen areas (docs/signage.md "Editing only some screens"). A group that only views Signage can be given
 * screens, screen groups, playlist folders and media folders; its members change what is in those and see everything else
 * read-only. The moderator tier changes everything, with or without areas. Pure: the API enforces it and the pages use the
 * same functions to decide which buttons to draw.
 */

export const SIGNAGE_AREA_TYPES = ["screen", "screen_group", "playlist_folder", "media_folder"] as const;
export type SignageAreaType = (typeof SIGNAGE_AREA_TYPES)[number];

export const SIGNAGE_AREAS_MAX = 200;

export interface SignageArea {
  type: SignageAreaType;
  id: string;
}

export const setSignageAreasSchema = z
  .object({ areas: z.array(z.object({ type: z.enum(SIGNAGE_AREA_TYPES), id: z.string().uuid() }).strict()).max(SIGNAGE_AREAS_MAX) })
  .strict();

/** A group that can open Signage, with the areas it was given. */
export interface SignageAccessGroup {
  id: string;
  name: string;
  /** Moderators and admins of the module change everything, so areas make no difference to them. */
  tier: "user" | "moderator" | "admin";
  memberCount: number;
  areas: SignageArea[];
}

/** What one person may change. `all`: everything (the lists are then empty). Folder lists hold every folder below a given one too. */
export interface SignageWriteScope {
  all: boolean;
  /** Given by name, or through a screen group that was given. */
  screens: string[];
  screenGroups: string[];
  playlistFolders: string[];
  mediaFolders: string[];
}

export const SIGNAGE_NO_WRITE: SignageWriteScope = { all: false, screens: [], screenGroups: [], playlistFolders: [], mediaFolders: [] };
export const SIGNAGE_WRITE_ALL: SignageWriteScope = { ...SIGNAGE_NO_WRITE, all: true };

/** The areas of a person's groups worked out against the screens and folders as they are now (an area that is gone counts for nothing). */
export function signageWriteScope(
  areas: readonly SignageArea[],
  now: {
    screenIds: readonly string[];
    groupIds: readonly string[];
    members: ReadonlyArray<{ screenId: string; groupId: string }>;
    playlistFolders: readonly SignageFolder[];
    mediaFolders: readonly SignageFolder[];
  },
): SignageWriteScope {
  const given = (type: SignageAreaType) => new Set(areas.filter((a) => a.type === type).map((a) => a.id));
  const groups = given("screen_group");
  const screenGroups = now.groupIds.filter((id) => groups.has(id));
  const named = given("screen");
  const through = new Set(now.members.filter((m) => groups.has(m.groupId)).map((m) => m.screenId));
  const under = (type: SignageAreaType, folders: readonly SignageFolder[]) => {
    const roots = given(type);
    const out = new Set<string>();
    for (const f of folders) if (roots.has(f.id)) for (const id of signageFolderSubtree(f.id, folders)) out.add(id);
    return [...out];
  };
  return {
    all: false,
    screens: now.screenIds.filter((id) => named.has(id) || through.has(id)),
    screenGroups,
    playlistFolders: under("playlist_folder", now.playlistFolders),
    mediaFolders: under("media_folder", now.mediaFolders),
  };
}

/**
 * A screen, a whole screen group, or every screen. Only full access covers "all", and a group must have been given itself:
 * holding each of its screens today says nothing about the ones added tomorrow.
 */
export function mayChangeSignageTarget(scope: SignageWriteScope, target: { targetType: string; targetId: string | null }): boolean {
  if (scope.all) return true;
  if (!target.targetId) return false;
  if (target.targetType === "screen") return scope.screens.includes(target.targetId);
  return target.targetType === "group" && scope.screenGroups.includes(target.targetId);
}

/** An entry is changed as a whole, so every screen in it must be the person's. */
export function mayChangeSignageEntry(scope: SignageWriteScope, items: ReadonlyArray<{ targetType: string; targetId: string | null }>): boolean {
  return scope.all || (items.length > 0 && items.every((i) => mayChangeSignageTarget(scope, i)));
}

/** Whether what is IN the folder may be changed (its files or playlists, and its subfolders). The top level is only for full access. */
export function mayChangeInSignageFolder(scope: SignageWriteScope, kind: "playlist" | "media", folderId: string | null): boolean {
  if (scope.all) return true;
  return folderId !== null && (kind === "playlist" ? scope.playlistFolders : scope.mediaFolders).includes(folderId);
}

/** The folder itself (rename, move, delete): decided by the folder it is in, so a given folder stays where an admin put it. */
export function mayChangeSignageFolder(scope: SignageWriteScope, kind: "playlist" | "media", folder: { parentId: string | null }): boolean {
  return mayChangeInSignageFolder(scope, kind, folder.parentId);
}
