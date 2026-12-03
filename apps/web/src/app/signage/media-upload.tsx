"use client";

import { useRef, useState } from "react";
import { SIGNAGE_LIMITS, type SignageMedia } from "@lampstand/shared";
import { bytes } from "./signage-ui";

export interface Upload {
  key: number;
  name: string;
  done: number;
  total: number;
  error: string | null;
}

/** One file to the library. XMLHttpRequest, not fetch: it is the one that reports upload progress. */
function send(file: File, folderId: string | null, progress: (done: number, total: number) => void): Promise<SignageMedia> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file, file.name);
    // Straight to the API (Caddy routes /api/v1/* there), never through the web's /api/signage proxy: Next's middleware
    // keeps only the first 10 MB of a request body, so every video over that arrived cut short and the API aborted it.
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/v1/signage/media${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => progress(e.loaded, e.total || file.size);
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as SignageMedia & { message?: unknown };
        if (xhr.status < 300) return resolve(body);
        reject(new Error(typeof body.message === "string" ? body.message : `Upload failed (${xhr.status})`));
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("The upload stopped (network)"));
    xhr.send(form);
  });
}

/**
 * Uploads with their progress. `inOrder` sends one file at a time, so `onUploaded` is called in the order the files were
 * chosen (a playlist keeps that order).
 */
export function useMediaUploads(onUploaded: (m: SignageMedia) => void, inOrder = false) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const done = useRef(onUploaded);
  done.current = onUploaded;
  const queue = useRef<Promise<void>>(Promise.resolve());

  function upload(files: FileList | File[], folderId: string | null) {
    for (const f of Array.from(files)) {
      const key = Date.now() + Math.random();
      const tooBig = f.size > SIGNAGE_LIMITS.maxUploadBytes;
      setUploads((u) => [...u, { key, name: f.name, done: 0, total: f.size, error: tooBig ? `Larger than ${bytes(SIGNAGE_LIMITS.maxUploadBytes)}` : null }]);
      if (tooBig) continue;
      const run = async () => {
        try {
          const m = await send(f, folderId, (n, total) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, done: n, total } : x))));
          setUploads((u) => u.filter((x) => x.key !== key));
          done.current(m);
        } catch (e) {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: (e as Error).message } : x)));
        }
      };
      if (inOrder) queue.current = queue.current.then(run);
      else void run();
    }
  }

  return { uploads, upload, busy: uploads.some((u) => !u.error), dismiss: (key: number) => setUploads((u) => u.filter((x) => x.key !== key)) };
}

export function UploadList({ uploads, onDismiss }: { uploads: Upload[]; onDismiss: (key: number) => void }) {
  if (!uploads.length) return null;
  return (
    <ul className="space-y-2" aria-live="polite">
      {uploads.map((u) => (
        <li key={u.key} className="text-sm">
          <div className="flex justify-between gap-2">
            <span className="truncate text-slate-800 dark:text-slate-100">{u.name}</span>
            <span className={u.error ? "text-rose-700 dark:text-rose-300" : "text-slate-500 dark:text-slate-400"}>{u.error ?? `${Math.round((u.done / Math.max(1, u.total)) * 100)}%`}</span>
          </div>
          {!u.error ? (
            <progress className="h-1.5 w-full" value={u.done} max={u.total} aria-label={`Uploading ${u.name}`} />
          ) : (
            <button type="button" className="text-xs text-brand-600 underline dark:text-brand-400" onClick={() => onDismiss(u.key)}>
              Dismiss
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Props for an area that takes dropped files (and ignores dragged text or links). */
export function useFileDrop(enabled: boolean, onFiles: (files: FileList) => void) {
  const [dragging, setDragging] = useState(false);
  const hasFiles = (e: React.DragEvent) => enabled && e.dataTransfer.types.includes("Files");
  return {
    dragging,
    props: {
      onDragOver: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(true);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: (e: React.DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
      },
    },
  };
}
