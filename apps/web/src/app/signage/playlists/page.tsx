"use client";

import { Suspense, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FolderPlus, ListVideo, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { mayChangeInSignageFolder, mayChangeSignageFolder, signageFolderChain, signageFolderPath, signageFolderSubtree, type SignageFolder, type SignagePlaylist, type SignagePlaylistItem, type SignagePlaylistUse } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { sendJson } from "@/components/assets-ui";
import { useSessionText } from "@/lib/use-session-text";
import { Modal } from "../../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Forbidden, Label, btnCls, dangerCls, inputCls, primaryCls, seconds, useSignageJson, useSignagePerms } from "../signage-ui";
import { FolderModal, FolderSelect, PLAYLISTS_TOP } from "../media-folders";
import { FolderTree } from "../media/folder-tree";
import { useMediaPreview } from "./media-preview";

/** The drag type of playlists being moved to a folder. */
const PLAYLIST_DRAG = "application/x-lampstand-signage-playlist";
const hrefOf = (id: string | null) => (id ? `/signage/playlists?folder=${id}` : "/signage/playlists");

/** An item in a few words, for its larger picture. */
const whatIs = (it: SignagePlaylistItem) =>
  it.folderId ? `Whole folder, ${it.folderCount} file${it.folderCount === 1 ? "" : "s"}` : it.mediaKind === "video" ? `Video, ${seconds(it.mediaDurationS ?? 0)}` : "Picture";

/** The page's order: what screens show or will show first, what nothing uses last. By name within each. */
const USE_GROUPS: Array<{ use: SignagePlaylistUse; title: string; hint: string }> = [
  { use: "active", title: "Active", hint: "Scheduled now or later, or a screen's fallback playlist." },
  { use: "past", title: "Past", hint: "Scheduled before, with nothing coming up." },
  { use: "unused", title: "Inactive", hint: "Not on any schedule or screen." },
];

/** Playlists: pictures and videos in order, each shown for its time. The schedule says which plays where and when. */
export default function SignagePlaylistsPage() {
  // useSearchParams (the open folder) needs a boundary.
  return (
    <Suspense fallback={<p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>}>
      <Playlists />
    </Suspense>
  );
}

function Playlists() {
  const perms = useSignagePerms();
  const router = useRouter();
  const asked = useSearchParams().get("folder");
  const { data, error, forbidden, reload } = useSignageJson<SignagePlaylist[]>("playlists");
  const folderList = useSignageJson<SignageFolder[]>("playlist-folders");
  const groupId = useId();
  const preview = useMediaPreview();
  const [adding, setAdding] = useState(false);
  const [folderForm, setFolderForm] = useState<SignageFolder | "new" | null>(null);
  // Kept for the tab: opening a playlist and coming back finds the same results.
  const [filter, setFilter] = useSessionText("lampstand.signage.playlists.search");
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState("");
  if (forbidden) return <Forbidden />;

  const folders = folderList.data ?? [];
  // A folder that is gone (deleted, an old link) is the top level.
  const current = folders.find((f) => f.id === asked) ?? null;
  const here = current?.id ?? null;
  const all = (data ?? []).filter((p) => !p.isAdhoc);
  const q = filter.trim().toLowerCase();
  const rows = all.filter((p) => (q ? p.name.toLowerCase().includes(q) : p.folderId === here));
  const mayChange = (folderId: string | null) => mayChangeInSignageFolder(perms.scope, "playlist", folderId);
  const only = perms.scope.all ? undefined : perms.scope.playlistFolders;
  const anyFolder = perms.scope.all || perms.scope.playlistFolders.length > 0;
  const countIn = (id: string | null) => {
    if (!id) return all.length;
    const inside = signageFolderSubtree(id, folders);
    return all.filter((p) => p.folderId && inside.has(p.folderId)).length;
  };

  async function moveTo(folderId: string | null, ids: string[]) {
    const p = all.find((x) => x.id === ids[0] && x.folderId !== folderId);
    if (!p) return;
    setErr(null);
    setNote("");
    try {
      await sendJson(`/api/signage/playlists/${p.id}`, "PATCH", { folderId });
      setNote(`Moved ${p.name} to ${signageFolderPath(folderId, folders) || PLAYLISTS_TOP}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
    void reload();
  }

  async function removeFolder(f: SignageFolder) {
    if (!window.confirm(`Delete the folder ${f.name}?`)) return;
    setErr(null);
    try {
      await sendJson(`/api/signage/playlist-folders/${f.id}`, "DELETE");
      router.push(hrefOf(f.parentId));
      void folderList.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const list =
    data === null ? (
      error ? null : <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
    ) : rows.length === 0 ? (
      <p className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
        {q ? "Nothing matches." : current ? "No playlists in this folder itself." : all.length ? "No playlists at the top level." : "No playlists yet. Upload pictures and videos on the Media page, then make a playlist of them."}
      </p>
    ) : (
      <div className="space-y-6">
        {USE_GROUPS.map(({ use, title, hint }) => {
          const inGroup = rows.filter((p) => p.use === use);
          if (!inGroup.length) return null;
          return (
            <section key={use} aria-labelledby={`${groupId}-${use}`} className="space-y-3">
              <div>
                <h2 id={`${groupId}-${use}`} className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {title} <span className="font-normal text-slate-500 dark:text-slate-400">({inGroup.length})</span>
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300">{hint}</p>
              </div>
              <ul className="grid gap-4 sm:grid-cols-2">
                {inGroup.map((p) => (
                  <li
                    key={p.id}
                    draggable={folders.length > 0 && mayChange(p.folderId)}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(PLAYLIST_DRAG, JSON.stringify([p.id]));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    className="min-w-0 rounded-md border border-slate-300 p-3 dark:border-slate-800"
                  >
                    <Link href={`/signage/playlists/${p.id}`} draggable={false} className="font-medium text-slate-900 hover:underline dark:text-slate-100">
                      {p.name}
                    </Link>
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      {q && p.folderId ? `${signageFolderPath(p.folderId, folders)} · ` : ""}
                      {p.items.length} item{p.items.length === 1 ? "" : "s"} · one loop {seconds(p.loopSeconds)}
                    </p>
                    {p.description ? <p className="text-sm text-slate-500 dark:text-slate-400">{p.description}</p> : null}
                    <div className="mt-2 flex gap-1 overflow-hidden" aria-hidden>
                      {p.items.slice(0, 8).map((it) =>
                        it.thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={it.id}
                            {...preview.bind({ key: it.id, name: it.mediaName, detail: whatIs(it), media: it.thumb })}
                            src={`/api/signage/media/${it.thumb.id}/thumb`}
                            alt=""
                            draggable={false}
                            className="h-18 w-32 shrink-0 rounded-sm object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <span key={it.id} className="h-18 w-32 shrink-0 rounded-sm bg-slate-200 dark:bg-slate-800" />
                        ),
                      )}
                    </div>
                    {p.warnings.length ? <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">{p.warnings[0]}</p> : null}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    );

  return (
    <div className="space-y-6">
      {/* Equal side columns keep the search in the middle of the page; where the three do not fit side by side they stack. */}
      <div className="@container">
        <div className="grid items-center gap-3 @4xl:grid-cols-[1fr_20rem_1fr]">
          <PageTitle icon={ListVideo}>Playlists</PageTitle>
          <PlaylistSearch value={filter} onChange={setFilter} />
          {anyFolder ? (
            <div className="flex flex-wrap gap-2 @4xl:justify-end">
              <button type="button" className={btnCls} onClick={() => setFolderForm("new")}>
                <FolderPlus className="h-4 w-4" aria-hidden /> New folder
              </button>
              <button type="button" className={primaryCls} onClick={() => setAdding(true)}>
                <Plus className="h-4 w-4" aria-hidden /> New playlist
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <p role="status" className="sr-only">
        {q && data ? `${rows.length} playlist${rows.length === 1 ? "" : "s"} found` : ""}
      </p>
      {anyFolder && !perms.write ? <p className="text-sm text-slate-600 dark:text-slate-300">You can see every playlist and change the ones in your own folders.</p> : null}
      <ErrorLine text={err ?? error ?? folderList.error} />
      {folders.length === 0 ? (
        list
      ) : (
        <div className="flex flex-col gap-4 md:flex-row md:items-start">
          <div className="md:sticky md:top-[calc(var(--header-h,0px)+1rem)] md:w-64 md:shrink-0">
            <FolderTree
              folders={folders}
              countIn={countIn}
              current={here}
              onOpen={() => setFilter("")}
              onDrop={anyFolder ? (folderId, ids) => void moveTo(folderId, ids) : undefined}
              canDrop={mayChange}
              top={PLAYLISTS_TOP}
              word="playlist"
              href={hrefOf}
              dragType={PLAYLIST_DRAG}
              storageKey="lampstand.signage.playlist-folders.collapsed"
            />
            {anyFolder ? <p className="mt-1 hidden text-xs text-slate-500 dark:text-slate-400 md:block">Drag a playlist onto a folder to move it there, or choose the folder under its Edit button.</p> : null}
            <p role="status" className="mt-1 text-xs text-slate-600 dark:text-slate-300">
              {note}
            </p>
          </div>
          <div className="min-w-0 flex-1 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
                {[null, ...signageFolderChain(here, folders)].map((f, i, chain) => (
                  <span key={f?.id ?? "top"} className="inline-flex items-center gap-1">
                    {i ? <span aria-hidden>/</span> : null}
                    {i === chain.length - 1 ? (
                      <span aria-current="page" className="font-medium text-slate-900 dark:text-slate-100">
                        {f?.name ?? PLAYLISTS_TOP}
                      </span>
                    ) : (
                      <Link href={hrefOf(f?.id ?? null)} onClick={() => setFilter("")} className="text-brand-600 hover:underline dark:text-brand-400">
                        {f?.name ?? PLAYLISTS_TOP}
                      </Link>
                    )}
                  </span>
                ))}
                {current && mayChangeSignageFolder(perms.scope, "playlist", current) ? (
                  <span className="ml-2 inline-flex flex-wrap gap-1">
                    <button type="button" className={btnCls} onClick={() => setFolderForm(current)}>
                      <Pencil className="h-3.5 w-3.5" aria-hidden /> Rename or move folder
                    </button>
                    <button type="button" className={dangerCls} onClick={() => void removeFolder(current)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete folder
                    </button>
                  </span>
                ) : null}
              </nav>
            </div>
            {list}
          </div>
        </div>
      )}
      {preview.card}
      {adding ? <NewPlaylistModal folders={folders} folder={mayChange(here) ? here : null} only={only} onClose={() => setAdding(false)} /> : null}
      {folderForm ? (
        <FolderModal
          endpoint="playlist-folders"
          top={PLAYLISTS_TOP}
          folder={folderForm === "new" ? null : folderForm}
          parent={mayChange(here) ? here : null}
          folders={folders}
          only={only}
          onClose={() => setFolderForm(null)}
          onSaved={() => {
            setFolderForm(null);
            void folderList.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** Filters by name as it is typed, across every folder. */
function PlaylistSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div role="search" className="relative mx-auto w-full max-w-xs">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label="Search playlists"
        placeholder="Search playlists"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden`}
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          title="Clear search"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
          className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

function NewPlaylistModal({ folders, folder, only, onClose }: { folders: SignageFolder[]; folder: string | null; only?: readonly string[]; onClose: () => void }) {
  const ids = { name: useId(), folder: useId() };
  const router = useRouter();
  const [name, setName] = useState("");
  const [folderId, setFolderId] = useState(folder);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const p = await sendJson<SignagePlaylist>("/api/signage/playlists", "POST", { name: name.trim(), folderId });
      router.push(`/signage/playlists/${p.id}`);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <Modal title="New playlist" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={ids.name}>Name</Label>
          <input id={ids.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sunday welcome" maxLength={120} required />
        </div>
        {folders.length ? (
          <div>
            <Label htmlFor={ids.folder}>Folder</Label>
            <FolderSelect id={ids.folder} folders={folders} value={folderId} onChange={setFolderId} only={only} top={PLAYLISTS_TOP} />
          </div>
        ) : null}
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={!name.trim()}>
            Make it
          </button>
        </div>
      </form>
    </Modal>
  );
}
