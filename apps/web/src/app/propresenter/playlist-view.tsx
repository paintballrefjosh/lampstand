"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Film, ListMusic, Music, Presentation } from "lucide-react";
import { flattenPlaylists, type ProPresenterActivePlaylist, type ProPresenterDeck, type ProPresenterPlaylist, type ProPresenterPlaylistItem, type ProPresenterPlaylistNode, type ProPresenterPosition } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { ppUrl } from "./pp-url";
import { SlideGrid } from "./slide-grid";

async function getJson<T>(url: string): Promise<T | null> {
  const r = await fetch(url, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
  return r?.ok ? ((await r.json()) as T) : null;
}

/**
 * The playlist as if sitting at ProPresenter: pick a playlist, see every item in order (headers, presentations, media, audio),
 * and open a presentation to see its slides in the arrangement that item plays. The item that is on now is marked and open, and
 * its live slide is followed. Look only: slides are not clickable here (every cue trigger in ProPresenter's API would take it out
 * of the playlist, see .claude/rules/church-apps.md).
 */
export function PlaylistView({ machineId, position }: { machineId: string; position: ProPresenterPosition | null }) {
  const [tree, setTree] = useState<ProPresenterPlaylistNode[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState<ProPresenterPlaylist | null>(null);
  const [active, setActive] = useState<ProPresenterActivePlaylist | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getJson<{ playlists: ProPresenterPlaylistNode[] }>(ppUrl(machineId, "playlists")).then((b) => {
      if (b) setTree(b.playlists);
      else setError("The playlists could not be read from ProPresenter.");
    });
  }, [machineId]);
  usePoll(async () => setActive(await getJson<ProPresenterActivePlaylist>(ppUrl(machineId, "playlists/active"))), 2_000);

  const options = useMemo(() => flattenPlaylists(tree ?? []), [tree]);
  // The playlist that is playing is the one shown until the person picks another.
  const shown = chosen ?? (active?.playlistUuid && options.some((o) => o.uuid === active.playlistUuid) ? active.playlistUuid : (options[0]?.uuid ?? null));

  const loadPlaylist = async () => {
    if (!shown) return;
    const p = await getJson<ProPresenterPlaylist>(ppUrl(machineId, `playlists/${shown}`));
    if (p) {
      setPlaylist(p);
      setError(null);
    } else setError("That playlist could not be read.");
  };
  useEffect(() => {
    setPlaylist(null);
    void loadPlaylist();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  usePoll(loadPlaylist, 5_000, { enabled: !!shown, immediate: false });

  return (
    <section aria-labelledby="pp-playlist" className="space-y-3 rounded-md border border-slate-300 p-4 dark:border-slate-800">
      <div className="flex flex-wrap items-end gap-3">
        <h2 id="pp-playlist" className="mr-auto text-lg font-semibold">
          Playlist
        </h2>
        {options.length ? (
          <label className="text-sm text-slate-600 dark:text-slate-300">
            <span className="mr-2">Show</span>
            <select
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
              value={shown ?? ""}
              onChange={(e) => setChosen(e.target.value)}
            >
              {options.map((o) => (
                <option key={o.uuid} value={o.uuid}>
                  {o.name}
                  {o.uuid === active?.playlistUuid ? " (playing)" : ""}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">{error}</p> : null}
      {tree && options.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">ProPresenter has no playlists.</p> : null}
      {playlist ? (
        <ol aria-label={`Items in ${playlist.name}`} className="space-y-2">
          {playlist.items.map((item) => (
            <Item key={item.uuid} machineId={machineId} playlist={playlist} item={item} playing={active?.playlistUuid === playlist.uuid && active.itemUuid === item.uuid} position={position} />
          ))}
        </ol>
      ) : shown ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : null}
      {playlist && playlist.items.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">This playlist has no items.</p> : null}
    </section>
  );
}

function Item({ machineId, playlist, item, playing, position }: { machineId: string; playlist: ProPresenterPlaylist; item: ProPresenterPlaylistItem; playing: boolean; position: ProPresenterPosition | null }) {
  const [open, setOpen] = useState(false);
  const [deck, setDeck] = useState<ProPresenterDeck | null | undefined>(undefined);
  const expanded = open || playing;
  const canOpen = item.kind === "presentation" && !!item.presentationUuid;

  const load = async () => {
    const b = await getJson<{ deck: ProPresenterDeck | null }>(ppUrl(machineId, `playlists/${playlist.uuid}/items/${item.index}/deck`));
    if (b) setDeck(b.deck);
  };
  // Read when opened; the playing item is read again as it is edited.
  useEffect(() => {
    if (expanded && canOpen && deck === undefined) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, canOpen]);
  usePoll(load, 5_000, { enabled: expanded && canOpen && playing, immediate: false });

  if (item.kind === "header") {
    return (
      <li className="flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-100" style={{ borderLeft: `6px solid ${item.color ?? "#64748b"}` }}>
        <span className="sr-only">Header: </span>
        {item.name}
      </li>
    );
  }
  const Icon = item.kind === "presentation" ? Presentation : item.kind === "audio" ? Music : item.kind === "media" ? Film : ListMusic;
  const live = playing && !!deck && position?.presentationUuid === deck.uuid && position.totalCues === deck.cues.length ? position.index : null;
  return (
    <li className={`rounded-md border ${playing ? "border-amber-500 ring-2 ring-amber-400" : "border-slate-300 dark:border-slate-700"} ${item.hidden ? "opacity-80" : ""}`}>
      <div className="flex items-center gap-2 px-3 py-2">
        {canOpen ? (
          <button type="button" aria-expanded={expanded} aria-label={`${expanded ? "Hide" : "Show"} the slides of ${item.name}`} onClick={() => setOpen((o) => !o)} className="rounded-sm p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800">
            {expanded ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
          </button>
        ) : (
          <span className="w-5" aria-hidden />
        )}
        <Icon className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{item.name}</span>
          <span className="block text-xs text-slate-500 dark:text-slate-400">
            {item.kind === "presentation" ? "Presentation" : item.kind === "media" ? "Media" : item.kind === "audio" ? "Audio" : item.kind === "placeholder" ? "Placeholder" : "Item"}
            {item.arrangementName ? ` · arrangement "${item.arrangementName}"` : ""}
            {item.duration !== null ? ` · ${Math.round(item.duration)} s` : ""}
            {item.hidden ? " · hidden" : ""}
          </span>
        </span>
        {playing ? <span className="shrink-0 rounded-sm bg-amber-300 px-1.5 text-xs font-semibold text-slate-900">Playing</span> : null}
      </div>
      {expanded && canOpen ? (
        <div className="border-t border-slate-200 p-3 dark:border-slate-800">
          {deck === undefined ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">Loading slides…</p>
          ) : deck === null ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">ProPresenter did not give this presentation&apos;s slides.</p>
          ) : (
            <SlideGrid machineId={machineId} deck={deck} current={live} onShow={null} />
          )}
        </div>
      ) : null}
    </li>
  );
}
