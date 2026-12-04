"use client";

import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Clapperboard, Folder, FolderInput, FolderPlus, Pencil, Trash2, Upload } from "lucide-react";
import { SIGNAGE_LIMITS, signageFolderChain, signageFolderMedia, signageFolderPath, signageFolderSubtree, sortSignageFolders, type SignageFolder, type SignageMedia } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { aspectOf, justifiedRows } from "@/lib/justified-rows";
import { Modal } from "../../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Forbidden, Label, btnCls, bytes, dangerCls, inputCls, primaryCls, seconds, useSignagePerms } from "../signage-ui";
import { UploadList, useFileDrop, useMediaUploads } from "../media-upload";
import { FolderSelect, TOP_LEVEL } from "../media-folders";
import { FolderTree, MEDIA_DRAG, folderHref } from "./folder-tree";

const STATUS_TEXT: Record<SignageMedia["status"], string> = {
  uploaded: "Waiting to be converted",
  processing: "Converting",
  ready: "Ready",
  failed: "Could not be converted",
  missing: "File missing: upload it again",
};

/** Pictures and videos for the screens. Each upload is converted once (1080p H.264, no sound; pictures resized). */
export default function SignageMediaPage() {
  // useSearchParams (the open folder) needs a boundary.
  return (
    <Suspense fallback={<p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>}>
      <MediaLibrary />
    </Suspense>
  );
}

function MediaLibrary() {
  const perms = useSignagePerms();
  const router = useRouter();
  const asked = useSearchParams().get("folder");
  const [rows, setRows] = useState<SignageMedia[] | null>(null);
  const [folders, setFolders] = useState<SignageFolder[]>([]);
  const [forbidden, setForbidden] = useState(false);
  const [editing, setEditing] = useState<SignageMedia | null>(null);
  const [folderForm, setFolderForm] = useState<SignageFolder | "new" | null>(null);
  const [moving, setMoving] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [movedNote, setMovedNote] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const filterId = useId();

  const load = useCallback(async () => {
    const opts: RequestInit = { credentials: "same-origin", cache: "no-store" };
    const [r, f] = await Promise.all([fetch("/api/signage/media", opts), fetch("/api/signage/folders", opts)]);
    if (r.status === 403) return setForbidden(true);
    if (f.ok) setFolders((await f.json()) as SignageFolder[]);
    if (r.ok) setRows((await r.json()) as SignageMedia[]);
  }, []);
  const { uploads, upload, busy: uploading, dismiss } = useMediaUploads(() => void load());
  const busy = uploading || rows?.some((m) => m.status === "uploaded" || m.status === "processing");
  usePoll(load, busy ? 4_000 : 30_000);

  // A folder that is gone (deleted, an old link) is the top level.
  const current = folders.find((f) => f.id === asked) ?? null;
  const here = current?.id ?? null;
  useEffect(() => setSelected([]), [here, filter]);
  const drop = useFileDrop(perms.write, (files) => upload(files, here));

  async function remove(m: SignageMedia) {
    const plays = m.usedBy.filter((u) => u.viaFolder).map((u) => u.playlistName);
    if (!window.confirm(`Delete ${m.name}?${plays.length ? ` It plays in ${plays.join(", ")} through its folder.` : ""}`)) return;
    setErr(null);
    try {
      await sendJson(`/api/signage/media/${m.id}`, "DELETE");
      void load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  /** Media dropped on a folder of the tree. */
  async function moveTo(folderId: string | null, ids: string[]) {
    const moving = ids.filter((id) => rows?.some((m) => m.id === id && m.folderId !== folderId));
    if (!moving.length) return;
    setErr(null);
    setMovedNote("");
    try {
      await sendMove(moving, folderId);
      setSelected([]);
      setMovedNote(`Moved ${moving.length} file${moving.length === 1 ? "" : "s"} to ${signageFolderPath(folderId, folders) || TOP_LEVEL}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
    void load();
  }

  async function removeFolder(f: SignageFolder) {
    if (!window.confirm(`Delete the folder ${f.name}?`)) return;
    setErr(null);
    try {
      await sendJson(`/api/signage/folders/${f.id}`, "DELETE");
      if (f.id === here) router.push(folderHref(f.parentId));
      void load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (forbidden) return <Forbidden />;
  // A search looks through the whole library; otherwise only the open folder is shown.
  const q = filter.trim().toLowerCase();
  const shown = (rows ?? []).filter((m) => (q ? m.name.toLowerCase().includes(q) : m.folderId === here));
  const shownFolders = sortSignageFolders(folders).filter((f) => (q ? f.name.toLowerCase().includes(q) : f.parentId === here));
  const picked = selected.filter((id) => shown.some((m) => m.id === id));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={Clapperboard}>Media</PageTitle>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Pictures (JPEG, PNG, WebP, HEIC) and videos (MP4, MOV, most others) up to {bytes(SIGNAGE_LIMITS.maxUploadBytes)}. Each is converted once to suit a 1080p TV; sound is removed.
          </p>
        </div>
        {perms.write ? (
          <div className="flex gap-2">
            <button type="button" className={btnCls} onClick={() => setFolderForm("new")}>
              <FolderPlus className="h-4 w-4" aria-hidden /> New folder
            </button>
            <button type="button" className={primaryCls} onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" aria-hidden /> Upload
            </button>
          </div>
        ) : null}
      </div>

      {perms.write ? (
        <div
          {...drop.props}
          className={`rounded-md border-2 border-dashed p-4 text-center text-sm ${drop.dragging ? "border-brand-500 bg-brand-50 text-slate-700 dark:bg-brand-950 dark:text-slate-200" : "border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300"}`}
        >
          Drop files here, or{" "}
          <button type="button" className="text-brand-600 underline dark:text-brand-400" onClick={() => fileRef.current?.click()}>
            choose them
          </button>
          {current ? `. They go into ${signageFolderPath(current.id, folders)}.` : "."}
          <input
            ref={fileRef}
            type="file"
            multiple
            accept="image/*,video/*"
            className="sr-only"
            aria-label="Choose files to upload"
            onChange={(e) => {
              if (e.target.files?.length) upload(e.target.files, here);
              e.target.value = "";
            }}
          />
        </div>
      ) : null}

      <UploadList uploads={uploads} onDismiss={dismiss} />
      <ErrorLine text={err} />

      <div className="flex flex-col gap-4 md:flex-row md:items-start">
        <div className="md:sticky md:top-[calc(var(--header-h,0px)+1rem)] md:w-64 md:shrink-0">
          <FolderTree folders={folders} media={rows ?? []} current={here} onOpen={() => setFilter("")} onDrop={perms.write ? (folderId, ids) => void moveTo(folderId, ids) : undefined} />
          {perms.write ? <p className="mt-1 hidden text-xs text-slate-500 dark:text-slate-400 md:block">Drag media onto a folder to move it there.</p> : null}
          <p role="status" className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            {movedNote}
          </p>
        </div>
        <div className="min-w-0 flex-1 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
          {[null, ...signageFolderChain(here, folders)].map((f, i, all) => (
            <span key={f?.id ?? "top"} className="inline-flex items-center gap-1">
              {i ? <span aria-hidden>/</span> : null}
              {i === all.length - 1 ? (
                <span aria-current="page" className="font-medium text-slate-900 dark:text-slate-100">
                  {f?.name ?? TOP_LEVEL}
                </span>
              ) : (
                <Link href={folderHref(f?.id ?? null)} className="text-brand-600 hover:underline dark:text-brand-400">
                  {f?.name ?? TOP_LEVEL}
                </Link>
              )}
            </span>
          ))}
          {current && perms.write ? (
            <span className="ml-2 inline-flex gap-1">
              <button type="button" className={btnCls} onClick={() => setFolderForm(current)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden /> Rename or move folder
              </button>
              <button type="button" className={dangerCls} onClick={() => void removeFolder(current)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete folder
              </button>
            </span>
          ) : null}
        </nav>
        <div className="w-full max-w-xs">
          <Label htmlFor={filterId}>Find</Label>
          <input id={filterId} type="search" className={inputCls} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Name, in any folder" />
        </div>
      </div>

      {q && shownFolders.length ? (
        <ul aria-label="Matching folders" className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {shownFolders.map((f) => {
            const n = signageFolderMedia(f.id, folders, rows ?? []).length;
            return (
              <li key={f.id}>
                <Link href={folderHref(f.id)} onClick={() => setFilter("")} className="flex items-center gap-2 rounded-md border border-slate-300 p-3 hover:bg-slate-100 dark:border-slate-800 dark:hover:bg-slate-800">
                  <Folder className="h-5 w-5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-slate-900 dark:text-slate-100">{signageFolderPath(f.id, folders)}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      {n} file{n === 1 ? "" : "s"}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}

      {perms.write && shown.length ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
          <button type="button" className={btnCls} onClick={() => setSelected(picked.length === shown.length ? [] : shown.map((m) => m.id))}>
            {picked.length === shown.length ? "Clear selection" : "Select all"}
          </button>
          {picked.length ? (
            <button type="button" className={primaryCls} onClick={() => setMoving(picked)}>
              <FolderInput className="h-4 w-4" aria-hidden /> Move {picked.length} to a folder
            </button>
          ) : null}
        </div>
      ) : null}

      {rows === null ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : shown.length === 0 && (q ? shownFolders.length === 0 : true) ? (
        <p className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          {q ? "Nothing matches." : current ? "No files in this folder itself." : rows.length ? "No files at the top level." : "Nothing uploaded yet."}
        </p>
      ) : shown.length ? (
        <MediaRows
          items={shown}
          folders={q ? folders : null}
          write={perms.write}
          selected={picked}
          onSelect={(id) => setSelected((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))}
          onRename={setEditing}
          onDelete={(m) => void remove(m)}
        />
      ) : null}
        </div>
      </div>

      {editing ? (
        <RenameModal
          m={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {folderForm ? (
        <FolderModal
          folder={folderForm === "new" ? null : folderForm}
          parent={here}
          folders={folders}
          onClose={() => setFolderForm(null)}
          onSaved={() => {
            setFolderForm(null);
            void load();
          }}
        />
      ) : null}
      {moving ? (
        <MoveModal
          ids={moving}
          from={here}
          folders={folders}
          onClose={() => setMoving(null)}
          onSaved={() => {
            setMoving(null);
            setSelected([]);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function FolderModal({ folder, parent, folders, onClose, onSaved }: { folder: SignageFolder | null; parent: string | null; folders: SignageFolder[]; onClose: () => void; onSaved: () => void }) {
  const ids = { name: useId(), parent: useId() };
  const [name, setName] = useState(folder?.name ?? "");
  const [parentId, setParentId] = useState(folder ? folder.parentId : parent);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sendJson(folder ? `/api/signage/folders/${folder.id}` : "/api/signage/folders", folder ? "PATCH" : "POST", { name: name.trim(), parentId });
      onSaved();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <Modal title={folder ? "Rename or move folder" : "New folder"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={ids.name}>Name</Label>
          <input id={ids.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <div>
          <Label htmlFor={ids.parent}>Inside</Label>
          <FolderSelect id={ids.parent} folders={folders} value={parentId} onChange={setParentId} exclude={folder ? signageFolderSubtree(folder.id, folders) : undefined} />
        </div>
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The API takes 500 at a time. */
async function sendMove(ids: string[], folderId: string | null) {
  for (let i = 0; i < ids.length; i += 500) await sendJson("/api/signage/media/move", "POST", { mediaIds: ids.slice(i, i + 500), folderId });
}

function MoveModal({ ids, from, folders, onClose, onSaved }: { ids: string[]; from: string | null; folders: SignageFolder[]; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const [folderId, setFolderId] = useState(from);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sendMove(ids, folderId);
      onSaved();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <Modal title={`Move ${ids.length} file${ids.length === 1 ? "" : "s"}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={id}>To</Label>
          <FolderSelect id={id} folders={folders} value={folderId} onChange={setFolderId} />
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">A playlist that includes a folder follows what is in it, so screens may change.</p>
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls}>
            Move
          </button>
        </div>
      </form>
    </Modal>
  );
}

const GAP = 6;

/** The page's width, measured (0 until the first layout). */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    setWidth(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Media as justified rows (like a photo library): each picture or video keeps its own shape and every row fills the width
 * (`justifiedRows`). The name and details sit in a strip over the picture's foot, shown on hover or keyboard focus, and
 * always on touch screens, which have no hover; a problem (conversion failed, file missing) is always shown.
 */
interface TileActions {
  write: boolean;
  onSelect: (id: string) => void;
  onRename: (m: SignageMedia) => void;
  onDelete: (m: SignageMedia) => void;
}

/** `folders` is given when the tiles come from different folders (a search): each then says where it is. */
function MediaRows({ items, folders, selected, ...actions }: { items: SignageMedia[]; folders: SignageFolder[] | null; selected: string[] } & TileActions) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const target = width && width < 640 ? 130 : 180;
  const rows = useMemo(() => justifiedRows(items.map((m) => aspectOf(m.width, m.height)), { containerWidth: width, targetHeight: target, gap: GAP }), [items, width, target]);
  return (
    <div ref={ref} className="w-full">
      {/* One flat list (a screen reader hears "list, N items"); each row ends with a zero-height break so rows are exactly
          the ones justifiedRows chose, whatever the rounding. Rows are spaced by each tile's bottom margin. */}
      <ul className="flex flex-wrap" style={{ columnGap: GAP }} aria-label="Media">
        {rows.map((row, r) => [
          ...row.map((b) => {
            const m = items[b.index]!;
            return <MediaTile key={m.id} m={m} width={b.width} height={b.height} where={folders ? signageFolderPath(m.folderId, folders) || TOP_LEVEL : null} selected={selected.includes(m.id)} dragIds={selected.includes(m.id) ? selected : [m.id]} {...actions} />;
          }),
          r < rows.length - 1 ? <li key={`break-${r}`} aria-hidden="true" className="h-0 basis-full" /> : null,
        ])}
      </ul>
    </div>
  );
}

const reveal = "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

function MediaTile({ m, width, height, where, selected, dragIds, write, onSelect, onRename, onDelete }: { m: SignageMedia; width: number; height: number; where: string | null; selected: boolean; dragIds: string[] } & TileActions) {
  const problem = m.status === "failed" || m.status === "missing";
  const kindDims = [m.kind === "video" ? "Video" : "Picture", m.width && m.height ? `${m.width}x${m.height}` : null].filter(Boolean).join(" ");
  const used = m.usedBy.length ? `In ${m.usedBy.map((u) => u.playlistName).join(", ")}` : "Not in a playlist";
  // Two short lines over the picture (a narrow portrait tile is mostly caption otherwise); the size goes in the tooltip.
  const details = m.status === "ready" ? `${where ?? kindDims} · ${used}` : STATUS_TEXT[m.status];
  const tooltip = [m.name, ...(where ? [where] : []), m.status === "ready" ? `${kindDims}, ${bytes(m.sizeBytes)}` : STATUS_TEXT[m.status], used].join("\n");
  return (
    <li
      draggable={write}
      onDragStart={(e) => {
        e.dataTransfer.setData(MEDIA_DRAG, JSON.stringify(dragIds));
        e.dataTransfer.effectAllowed = "move";
      }}
      tabIndex={write ? undefined : 0}
      aria-label={write ? undefined : tooltip.replaceAll("\n", ". ")}
      className={`group relative shrink-0 overflow-hidden rounded-md bg-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${selected ? "ring-4 ring-brand-500" : ""}`}
      style={{ width, height, marginBottom: GAP }}
      title={tooltip}
    >
      {m.hasThumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/signage/media/${m.id}/thumb`} alt="" draggable={false} className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <div className="flex h-full items-center justify-center p-2 text-center text-xs text-slate-200">{STATUS_TEXT[m.status]}</div>
      )}
      {write ? (
        <label className={`absolute left-1 top-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded bg-black/75 ${selected ? "" : reveal}`}>
          <input type="checkbox" className="h-4 w-4" checked={selected} onChange={() => onSelect(m.id)} aria-label={`Select ${m.name}`} />
        </label>
      ) : null}
      {m.kind === "video" && m.durationS ? <span className="absolute bottom-12 right-1 rounded bg-black/75 px-1 text-xs text-white">{seconds(m.durationS)}</span> : null}
      {problem ? <span className="absolute left-9 top-1 rounded bg-rose-700 px-1 text-xs text-white">{m.status === "missing" ? "File missing" : "Failed"}</span> : null}
      <div className={`absolute inset-x-0 bottom-0 bg-black/75 px-2 py-1 text-xs text-white ${problem ? "" : reveal}`}>
        <p className="truncate font-medium">{m.name}</p>
        <p className="truncate text-slate-200">{details}</p>
        {m.error ? <p className="line-clamp-2 text-rose-200">{m.error}</p> : null}
      </div>
      {write ? (
        <div className={`absolute right-1 top-1 flex gap-1 ${reveal}`}>
          <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded bg-black/75 text-white hover:bg-black" onClick={() => onRename(m)} aria-label={`Rename ${m.name}`}>
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded bg-black/75 text-white hover:bg-rose-700" onClick={() => onDelete(m)} aria-label={`Delete ${m.name}`}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
    </li>
  );
}

function RenameModal({ m, onClose, onSaved }: { m: SignageMedia; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const [name, setName] = useState(m.name);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sendJson(`/api/signage/media/${m.id}`, "PATCH", { name: name.trim() });
      onSaved();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <Modal title="Rename" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={id}>Name</Label>
          <input id={id} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">Uploaded as {m.originalName}.</p>
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
