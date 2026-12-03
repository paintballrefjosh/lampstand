"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Folder } from "lucide-react";
import { signageFolderChain, signageFolderMedia, signageFolderPath, sortSignageFolders, type SignageFolder, type SignageMedia } from "@lampstand/shared";
import { Modal } from "../../../monitoring/network-cisco/cisco-ui";
import { Label, btnCls, inputCls, primaryCls } from "../../signage-ui";
import { TOP_LEVEL } from "../../media-folders";

export type PickedItem = { mediaId: string; folderId: null } | { mediaId: null; folderId: string };

/**
 * The media library to add from: browse folder by folder, or search all of it. A file or a whole folder can be chosen. What
 * the playlist already names (including items added but not saved yet) is not offered again.
 */
export function MediaPicker({
  media,
  folders,
  already,
  onClose,
  onPick,
}: {
  media: SignageMedia[] | null;
  folders: SignageFolder[];
  already: ReadonlySet<string>;
  onClose: () => void;
  onPick: (picks: PickedItem[]) => void;
}) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [chosen, setChosen] = useState<PickedItem[]>([]);

  const q = search.trim().toLowerCase();
  const ready = (media ?? []).filter((m) => m.status === "ready");
  const offered = ready.filter((m) => !already.has(m.id));
  const files = offered.filter((m) => (q ? m.name.toLowerCase().includes(q) || signageFolderPath(m.folderId, folders).toLowerCase().includes(q) : m.folderId === open));
  const dirs = sortSignageFolders(folders).filter((f) => (q ? signageFolderPath(f.id, folders).toLowerCase().includes(q) : f.parentId === open));

  const idOf = (p: PickedItem) => p.mediaId ?? p.folderId!;
  const isOn = (id: string) => chosen.some((p) => idOf(p) === id);
  const toggle = (p: PickedItem) => setChosen((c) => (c.some((x) => idOf(x) === idOf(p)) ? c.filter((x) => idOf(x) !== idOf(p)) : [...c, p]));

  return (
    <Modal title="Add from the media library" onClose={onClose}>
      <div className="space-y-3">
        <div>
          <Label htmlFor={searchId}>Search</Label>
          <input id={searchId} type="search" className={inputCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="File or folder name" autoFocus />
        </div>

        {!q && open ? (
          <nav aria-label="Folder path" className="flex flex-wrap items-center gap-1 text-sm">
            {[null, ...signageFolderChain(open, folders)].map((f, i, all) => (
              <span key={f?.id ?? "top"} className="inline-flex items-center gap-1">
                {i ? <span aria-hidden>/</span> : null}
                {i === all.length - 1 ? (
                  <span className="font-medium text-slate-900 dark:text-slate-100">{f?.name ?? TOP_LEVEL}</span>
                ) : (
                  <button type="button" className="text-brand-600 underline dark:text-brand-400" onClick={() => setOpen(f?.id ?? null)}>
                    {f?.name ?? TOP_LEVEL}
                  </button>
                )}
              </span>
            ))}
          </nav>
        ) : null}

        {media === null ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
        ) : (
          <div className="max-h-[50vh] space-y-2 overflow-y-auto" tabIndex={-1}>
            {dirs.length ? (
              <ul aria-label="Folders" className="space-y-1">
                {dirs.map((f) => {
                  const n = signageFolderMedia(f.id, folders, media).length;
                  const path = signageFolderPath(f.id, folders);
                  const added = already.has(f.id);
                  return (
                    <li key={f.id} className={`flex items-center gap-2 rounded border-2 p-1 text-sm ${isOn(f.id) ? "border-brand-600" : "border-transparent"}`}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input type="checkbox" checked={isOn(f.id) || added} disabled={added} onChange={() => toggle({ mediaId: null, folderId: f.id })} aria-label={`Add the whole folder ${path}`} />
                        <Folder className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                        <span className="truncate text-slate-800 dark:text-slate-100">{q ? path : f.name}</span>
                        <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{added ? "already added" : `whole folder, ${n} file${n === 1 ? "" : "s"}`}</span>
                      </label>
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Open the folder ${path}`}
                        onClick={() => {
                          setSearch("");
                          setOpen(f.id);
                        }}
                      >
                        Open
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {files.length ? (
              <ul aria-label="Files" className="grid grid-cols-3 gap-2">
                {files.map((m) => (
                  <li key={m.id}>
                    <label className={`block cursor-pointer rounded border-2 p-1 text-xs focus-within:ring-2 focus-within:ring-brand-500 ${isOn(m.id) ? "border-brand-600" : "border-transparent"}`} title={[signageFolderPath(m.folderId, folders), m.name].filter(Boolean).join(" / ")}>
                      <input type="checkbox" className="sr-only" checked={isOn(m.id)} onChange={() => toggle({ mediaId: m.id, folderId: null })} />
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/signage/media/${m.id}/thumb`} alt="" className="aspect-video w-full rounded object-cover" loading="lazy" />
                      <span className="mt-1 block truncate text-slate-800 dark:text-slate-100">{m.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
            {!dirs.length && !files.length ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {q ? "Nothing matches. " : ready.length ? "Nothing more to add here. " : "Nothing is ready yet. "}
                <Link href="/signage/media" className="text-brand-600 underline dark:text-brand-400">
                  Media page
                </Link>
              </p>
            ) : null}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryCls} disabled={!chosen.length} onClick={() => onPick(chosen)}>
            Add {chosen.length || ""}
          </button>
        </div>
      </div>
    </Modal>
  );
}
