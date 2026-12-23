/**
 * Folders of media and of playlists (two separate trees with the same rules). Playlist folders only organize.
 *
 * Media folders (docs/signage.md "Media folders"). A folder only organizes the library, except that a playlist item may
 * name one: it then plays every file in it and in its subfolders, as the folder is at the time. Pure, used by the API
 * (compiler, playlist answers) and by the pages.
 */

export const SIGNAGE_FOLDER_LIMITS = { maxFolders: 500, maxDepth: 8 } as const;

export interface SignageFolder {
  id: string;
  name: string;
  parentId: string | null;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The folder and those above it, outermost first. Safe against a loop in the rows. */
function chain<F extends SignageFolder>(id: string | null, byId: ReadonlyMap<string, F>): F[] {
  const out: F[] = [];
  const seen = new Set<string>();
  let cur = id ? byId.get(id) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

export function signageFolderChain(id: string | null, folders: readonly SignageFolder[]): SignageFolder[] {
  return chain(id, new Map(folders.map((f) => [f.id, f])));
}

/** "Christmas / Lobby" ("" for the top level or a folder that is gone). */
export function signageFolderPath(id: string | null, folders: readonly SignageFolder[]): string {
  return signageFolderChain(id, folders)
    .map((f) => f.name)
    .join(" / ");
}

/** `id` and every folder under it. */
export function signageFolderSubtree(id: string, folders: readonly SignageFolder[]): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

export function sortSignageFolders<F extends SignageFolder>(folders: readonly F[]): F[] {
  return [...folders].sort((a, b) => byName(signageFolderPath(a.id, folders), signageFolderPath(b.id, folders)));
}

/** Every file in a folder and its subfolders, in playing order: the folder's own files by name, then each subfolder's. */
export function signageFolderMedia<M extends { id: string; name: string; folderId: string | null }>(id: string, folders: readonly SignageFolder[], media: readonly M[]): M[] {
  const inside = signageFolderSubtree(id, folders);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const keys = new Map<string, string[]>();
  const keyOf = (folderId: string) => {
    let k = keys.get(folderId);
    if (!k) keys.set(folderId, (k = chain(folderId, byId).map((f) => f.name)));
    return k;
  };
  return media
    .filter((m) => m.folderId !== null && inside.has(m.folderId))
    .sort((a, b) => {
      const x = keyOf(a.folderId!);
      const y = keyOf(b.folderId!);
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const c = byName(x[i]!, y[i]!);
        if (c) return c;
      }
      return x.length - y.length || byName(a.folderId!, b.folderId!) || byName(a.name, b.name) || a.id.localeCompare(b.id);
    });
}

export interface ExpandablePlaylistItem {
  mediaId: string | null;
  folderId: string | null;
  durationS: number | null;
  enabled: boolean;
  validFrom: string | null;
  validUntil: string | null;
  sound?: boolean;
}

/**
 * A playlist's items with each folder replaced by its files. The folder item's switch and dates apply to all of them; its
 * time applies to the pictures only (a video plays its own length, or the whole folder's videos would be cut short).
 */
export function expandSignagePlaylistItems(
  items: readonly ExpandablePlaylistItem[],
  folders: readonly SignageFolder[],
  media: ReadonlyArray<{ id: string; name: string; folderId: string | null; kind: string | null }>,
): Array<{ mediaId: string; durationS: number | null; enabled: boolean; validFrom: string | null; validUntil: string | null; sound: boolean }> {
  return items.flatMap(({ mediaId, folderId, durationS, enabled, validFrom, validUntil, sound }) => {
    if (!folderId) return mediaId ? [{ mediaId, durationS, enabled, validFrom, validUntil, sound: !!sound }] : [];
    return signageFolderMedia(folderId, folders, media).map((m) => ({ mediaId: m.id, durationS: m.kind === "video" ? null : durationS, enabled, validFrom, validUntil, sound: !!sound }));
  });
}

/** Why a folder cannot be called `name` under `parentId`, or null. `id` is the folder itself when it exists already. */
export function signageFolderProblem(input: { id: string | null; name: string; parentId: string | null }, folders: readonly SignageFolder[]): string | null {
  const { id, name, parentId } = input;
  if (parentId && !folders.some((f) => f.id === parentId)) return "That folder no longer exists.";
  const subtree = id ? signageFolderSubtree(id, folders) : new Set<string>();
  if (parentId && subtree.has(parentId)) return "A folder cannot be moved into itself.";
  // How far the deepest folder inside the moved one sits below it.
  const height = id ? Math.max(...[...subtree].map((x) => signageFolderChain(x, folders).length)) - signageFolderChain(id, folders).length : 0;
  if (signageFolderChain(parentId, folders).length + 1 + height > SIGNAGE_FOLDER_LIMITS.maxDepth) return `Folders can be at most ${SIGNAGE_FOLDER_LIMITS.maxDepth} deep.`;
  if (folders.some((f) => f.id !== id && f.parentId === parentId && byName(f.name, name) === 0)) return `There is already a folder called "${name}" there.`;
  return null;
}
