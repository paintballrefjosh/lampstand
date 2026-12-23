"use client";

import Link from "next/link";
import type { SignagePreview } from "@lampstand/shared";
import { seconds } from "./signage-ui";

/** A playlist's name, highlighted, as the way to its page. */
export function PlaylistLink({ id, name }: { id: string; name: string }) {
  return (
    <Link href={`/signage/playlists/${id}`} className="rounded-sm bg-brand-50 px-1.5 py-0.5 font-semibold text-brand-700 underline dark:bg-slate-800 dark:text-brand-300">
      {name}
    </Link>
  );
}

/** What a screen is due to show at the preview's moment: which rule won and why, the playlist, its items and the rules passed over. */
export function PreviewDetail({ preview: p }: { preview: SignagePreview }) {
  return (
    <>
      <p className="text-sm text-slate-700 dark:text-slate-200">{p.why}</p>
      {p.playlistId && p.playlistName ? (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          Playlist: <PlaylistLink id={p.playlistId} name={p.playlistName} />
        </p>
      ) : null}
      {p.power === "off" ? <p className="text-sm font-medium text-slate-700 dark:text-slate-200">The TV is off by its power schedule then.</p> : null}
      {p.items.length ? (
        <ol className="space-y-1 text-sm">
          {p.items.map((it, i) => (
            <li key={`${it.mediaId}-${i}`} className="flex items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/signage/media/${it.mediaId}/thumb`} alt="" className="h-8 w-14 rounded-sm object-cover" loading="lazy" />
              <span className="flex-1 truncate text-slate-800 dark:text-slate-100">{it.name}</span>
              <span className="text-slate-500 dark:text-slate-400">{seconds(it.seconds)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {p.candidates.length > 1 || (!p.playlistId && p.candidates.length > 0) ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-brand-600 dark:text-brand-400">Everything that could show then ({p.candidates.length})</summary>
          <ul className="mt-2 space-y-1">
            {p.candidates.map((c, i) => (
              <li key={i} className={c.won ? "font-medium text-slate-900 dark:text-slate-100" : "text-slate-600 dark:text-slate-300"}>
                {c.won ? "Shown: " : ""}
                {c.name} ({c.playlistName}){c.note ? ` - ${c.note}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
