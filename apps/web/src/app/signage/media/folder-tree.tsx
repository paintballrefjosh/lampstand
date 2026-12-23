"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Folder, Images } from "lucide-react";
import { signageFolderChain, sortSignageFolders, type SignageFolder } from "@lampstand/shared";
import { TOP_LEVEL } from "../media-folders";

/**
 * The drag type of library files being moved. Its own type, so a dragged tile is never taken for files from the computer
 * (the upload drop area answers only to "Files").
 */
export const MEDIA_DRAG = "application/x-lampstand-signage-media";

/** How long a drag rests on a closed folder before it opens. */
const OPEN_AFTER_MS = 700;

export const folderHref = (id: string | null) => (id ? `/signage/media?folder=${id}` : "/signage/media");

/** The library's folders (or the playlists') as a tree, like the wiki's page tree. A folder that `canDrop` takes what is dragged when `onDrop` is given. */
export function FolderTree({
  folders,
  countIn,
  current,
  onOpen,
  onDrop,
  canDrop = () => true,
  top = TOP_LEVEL,
  word = "file",
  href = folderHref,
  dragType = MEDIA_DRAG,
  storageKey = "lampstand.signage.folders.collapsed",
}: {
  folders: SignageFolder[];
  /** How many things are in the folder and its subfolders (null = altogether). */
  countIn: (folderId: string | null) => number;
  current: string | null;
  onOpen: () => void;
  onDrop?: (folderId: string | null, ids: string[]) => void;
  canDrop?: (folderId: string | null) => boolean;
  top?: string;
  word?: string;
  href?: (id: string | null) => string;
  dragType?: string;
  storageKey?: string;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      setCollapsed(new Set(JSON.parse(localStorage.getItem(storageKey) ?? "[]") as string[]));
    } catch {
      // A browser that keeps nothing starts with every folder open.
    }
  }, [storageKey]);

  function keep(next: ReadonlySet<string>) {
    setCollapsed(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      // as above
    }
  }

  // The open folder is always in view, whatever was closed before.
  const folderKey = folders.map((f) => `${f.id}:${f.parentId}`).join();
  useEffect(() => {
    const above = signageFolderChain(current, folders).slice(0, -1);
    if (above.some((f) => collapsed.has(f.id))) keep(new Set([...collapsed].filter((id) => !above.some((f) => f.id === id))));
    // Only when another folder is opened: closing one above the open folder must stay possible.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, folderKey]);

  const children = useMemo(() => {
    const by = new Map<string | null, SignageFolder[]>();
    for (const f of sortSignageFolders(folders)) by.set(f.parentId, [...(by.get(f.parentId) ?? []), f]);
    return by;
  }, [folders]);

  function stopTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => {
    const end = () => {
      stopTimer();
      setOver(null);
    };
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragend", end);
      stopTimer();
    };
  }, []);

  function dropProps(folderId: string | null) {
    if (!onDrop || !canDrop(folderId)) return {};
    const key = folderId ?? "top";
    const ours = (e: React.DragEvent) => e.dataTransfer.types.includes(dragType);
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!ours(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move" as const;
        if (over === key) return;
        setOver(key);
        stopTimer();
        if (folderId && collapsed.has(folderId)) timer.current = setTimeout(() => keep(new Set([...collapsed].filter((x) => x !== folderId))), OPEN_AFTER_MS);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        stopTimer();
        setOver((o) => (o === key ? null : o));
      },
      onDrop: (e: React.DragEvent) => {
        if (!ours(e)) return;
        e.preventDefault();
        e.stopPropagation();
        stopTimer();
        setOver(null);
        try {
          onDrop(folderId, JSON.parse(e.dataTransfer.getData(dragType)) as string[]);
        } catch {
          // Not something this page put there.
        }
      },
    };
  }

  function row(folder: SignageFolder | null, depth: number) {
    const id = folder?.id ?? null;
    const kids = children.get(id) ?? [];
    const closed = !!id && collapsed.has(id);
    const here = id === current;
    const count = countIn(id);
    const name = folder?.name ?? top;
    return (
      <li key={id ?? "top"}>
        <div
          {...dropProps(id)}
          className={`flex items-center gap-1 rounded-md pr-2 ${over === (id ?? "top") ? "bg-brand-100 ring-2 ring-brand-500 dark:bg-brand-900" : here ? "bg-slate-200 dark:bg-slate-800" : "hover:bg-slate-100 dark:hover:bg-slate-800"}`}
          style={{ paddingLeft: depth * 12 }}
        >
          {folder && kids.length ? (
            <button
              type="button"
              className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-sm text-slate-500 dark:text-slate-400"
              aria-expanded={!closed}
              aria-label={`Folders in ${name}`}
              onClick={() => keep(closed ? new Set([...collapsed].filter((x) => x !== folder.id)) : new Set([...collapsed, folder.id]))}
            >
              {closed ? <ChevronRight className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
            </button>
          ) : (
            <span className="w-6 shrink-0" aria-hidden />
          )}
          <Link href={href(id)} onClick={onOpen} draggable={false} aria-current={here ? "page" : undefined} className="flex min-h-[32px] min-w-0 flex-1 items-center gap-2 text-sm text-slate-800 dark:text-slate-100">
            {folder ? <Folder className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden /> : <Images className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />}
            <span className={`truncate ${here ? "font-medium" : ""}`}>{name}</span>
            <span className="ml-auto shrink-0 text-xs text-slate-600 dark:text-slate-300">
              {count}
              <span className="sr-only"> {word}{count === 1 ? "" : "s"}</span>
            </span>
          </Link>
        </div>
        {folder && kids.length && !closed ? <ul>{kids.map((k) => row(k, depth + 1))}</ul> : null}
      </li>
    );
  }

  return (
    <nav aria-label="Folders" className="max-h-60 overflow-y-auto rounded-md border border-slate-300 p-1 dark:border-slate-800 md:max-h-[70vh]">
      <ul>
        {row(null, 0)}
        {(children.get(null) ?? []).map((f) => row(f, 1))}
      </ul>
    </nav>
  );
}
