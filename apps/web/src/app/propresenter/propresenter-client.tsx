"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Square, CircleCheck, AlertTriangle, Lock, LockOpen } from "lucide-react";
import type { ProPresenterDeck, ProPresenterPosition } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { SlideGrid } from "./slide-grid";
import { PlaylistView } from "./playlist-view";

/** The slides are read again this often (an edit in ProPresenter), and at once when the presentation changes. */
const DECK_EVERY_MS = 5_000;

export function PropresenterClient({ canControl }: { canControl: boolean }) {
  const [position, setPosition] = useState<ProPresenterPosition | null>(null);
  const [deck, setDeck] = useState<ProPresenterDeck | null | undefined>(undefined);
  // Every visit starts view-only: a stray click goes straight to the screens in the building.
  const [unlocked, setUnlocked] = useState(false);
  const [view, setView] = useState<"slides" | "playlist">("slides");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const read = useRef({ key: "", at: 0 });
  const confirmed = useRef("");

  async function refresh(force = false) {
    const r = await fetch("/api/propresenter/position", { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) return;
    const p = (await r.json()) as ProPresenterPosition;
    setPosition(p);
    if (!p.reachable) return;
    const key = `${p.presentationUuid}:${p.totalCues}`;
    if (!force && key === read.current.key && Date.now() - read.current.at < DECK_EVERY_MS) return;
    read.current = { key, at: Date.now() };
    const d = await fetch("/api/propresenter/deck", { credentials: "same-origin", cache: "no-store" });
    if (d.ok) setDeck(((await d.json()) as { deck: ProPresenterDeck | null }).deck);
    else read.current.key = "";
  }

  // Polling every second is fine for the live-control use case; PP7 reacts
  // to commands faster than that already. A hidden tab stops asking.
  usePoll(refresh, 1_000);

  async function send(path: string, body?: unknown) {
    setErr(null);
    setBusy(true);
    try {
      const r = await fetch(`/api/propresenter/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) {
        const b = (await r.json().catch(() => ({}))) as { message?: string };
        setErr(b.message ?? `Request failed (${r.status})`);
      }
      await refresh(!r.ok);
    } catch {
      setErr("No answer from the dashboard.");
    } finally {
      setBusy(false);
    }
  }

  if (position && !position.configured) {
    return (
      <p className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
        ProPresenter isn&apos;t configured. Set <code className="mx-0.5">propresenter.host</code> /{" "}
        <code className="mx-0.5">propresenter.port</code> (default 1025) and
        optionally <code className="mx-0.5">propresenter.password</code> in{" "}
        <a className="underline" href="/propresenter/settings">Settings</a>.
      </p>
    );
  }

  const same = !!deck && position?.presentationUuid === deck.uuid;
  // The cue numbers are only trusted while ProPresenter counts as many as the grid shows.
  const mismatch = same && position?.totalCues !== null && position?.totalCues !== deck?.cues.length;
  const ready = canControl && unlocked && !!position?.reachable;
  const shown = deck ? `${deck.uuid}:${deck.version}` : "";
  // With no position (the output was cleared) the count cannot be checked, so only slides it agreed with before stay clickable.
  if (same && !mismatch) confirmed.current = shown;
  const clickable = ready && !!deck && deck.playlist === null && !mismatch && (same || (position?.presentationUuid === null && confirmed.current === shown));

  return (
    <div className="space-y-4">
      <div className="sticky top-[var(--header-h,0px)] z-10 flex flex-wrap items-center gap-3 rounded-md border border-slate-300 bg-white p-3 dark:border-slate-800 dark:bg-slate-950">
        <span role="status" className="mr-auto text-sm">
          {!position ? (
            <span className="text-slate-500 dark:text-slate-400">Connecting…</span>
          ) : position.reachable ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
              <CircleCheck className="h-4 w-4" aria-hidden /> Connected
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-400">
              <AlertTriangle className="h-4 w-4" aria-hidden /> Unreachable
              {position.error ? <span className="text-xs">: {position.error}</span> : null}
            </span>
          )}
        </span>
        {canControl ? (
          <>
            <button
              type="button"
              aria-pressed={unlocked}
              onClick={() => setUnlocked((u) => !u)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm disabled:cursor-not-allowed ${unlocked ? "border-amber-500 bg-amber-100 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200" : "border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"}`}
            >
              {unlocked ? <LockOpen className="h-4 w-4" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
              {unlocked ? "Controls unlocked" : "Unlock controls"}
            </button>
            <button type="button" disabled={!ready || busy} onClick={() => void send("previous")} className="inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm disabled:cursor-not-allowed border-slate-300 enabled:hover:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:enabled:hover:bg-slate-800 dark:disabled:text-slate-400">
              <ChevronLeft className="h-5 w-5" aria-hidden /> Previous
            </button>
            <button type="button" disabled={!ready || busy} onClick={() => void send("next")} className="inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm disabled:cursor-not-allowed border-slate-300 enabled:hover:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:enabled:hover:bg-slate-800 dark:disabled:text-slate-400">
              Next <ChevronRight className="h-5 w-5" aria-hidden />
            </button>
            <button type="button" disabled={!ready || busy} onClick={() => void send("clear")} className="inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm disabled:cursor-not-allowed border-rose-300 text-rose-700 enabled:hover:bg-rose-50 disabled:text-slate-500 dark:border-rose-700 dark:text-rose-300 dark:enabled:hover:bg-rose-900/30 dark:disabled:text-slate-400">
              <Square className="h-4 w-4" aria-hidden /> Clear output
            </button>
          </>
        ) : null}
        <p role="alert" className="w-full text-sm text-rose-700 empty:hidden dark:text-rose-400">
          {err}
        </p>
      </div>

      <div role="group" aria-label="View" className="inline-flex overflow-hidden rounded-md border border-slate-300 text-sm dark:border-slate-700">
        {(["slides", "playlist"] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`px-4 py-1.5 ${view === v ? "bg-brand-600 font-medium text-white" : "hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
            {v === "slides" ? "Active presentation" : "Playlist"}
          </button>
        ))}
      </div>

      {view === "playlist" ? <PlaylistView position={position} /> : null}

      <section hidden={view !== "slides"} aria-labelledby="pp-presentation" className="space-y-3 rounded-md border border-slate-300 p-4 dark:border-slate-800">
        <div>
          <h2 id="pp-presentation" className="text-lg font-semibold">
            {deck ? deck.name : deck === null ? "(no active presentation)" : "Active presentation"}
          </h2>
          {deck ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {deck.cues.length} slide{deck.cues.length === 1 ? "" : "s"}
              {deck.arrangement ? `, arrangement "${deck.arrangement}"` : ""}
              {clickable ? ". Click a slide to show it." : ""}
            </p>
          ) : null}
        </div>
        {canControl && deck && deck.playlist !== null ? (
          <p className="rounded-md border border-slate-300 bg-slate-100 p-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            Playing from the playlist &quot;{deck.playlist}&quot;. Clicking a slide would take ProPresenter out of the playlist and its arrangement, so slides cannot be clicked here. Previous
            and Next work.
          </p>
        ) : null}
        {mismatch ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
            ProPresenter counts {position?.totalCues} slides and this list has {deck?.cues.length}, so clicking a slide is switched off: it might show a different one.
          </p>
        ) : null}
        {deck ? <SlideGrid deck={deck} current={same && !mismatch ? (position?.index ?? null) : null} onShow={
              clickable
                ? (index) => {
                    if (!busy) void send("trigger", { uuid: deck.uuid, index, version: deck.version });
                  }
                : null
            } /> : null}
      </section>
    </div>
  );
}
