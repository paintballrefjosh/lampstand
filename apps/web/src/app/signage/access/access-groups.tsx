"use client";

import { useId, useState } from "react";
import { signageFolderPath, sortSignageFolders, type SignageAccessGroup, type SignageArea, type SignageAreaType, type SignageFolder, type SignageScreen, type SignageScreenGroup } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { ErrorLine, btnCls, primaryCls, useSignageJson } from "../signage-ui";

interface Choice {
  id: string;
  label: string;
}

const KINDS: Array<{ type: SignageAreaType; title: string; hint: string; none: string }> = [
  { type: "screen_group", title: "Screen groups", hint: "Every screen in the group, now and later.", none: "No screen groups yet." },
  { type: "screen", title: "Screens", hint: "Single screens.", none: "No screens yet." },
  { type: "playlist_folder", title: "Playlist folders", hint: "The playlists in it and in the folders inside it.", none: "No playlist folders yet: make one on the Playlists page." },
  { type: "media_folder", title: "Media folders", hint: "The files in it and in the folders inside it.", none: "No media folders yet: make one on the Media page." },
];

const keyOf = (a: SignageArea) => `${a.type}:${a.id}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function AccessGroups() {
  const groups = useSignageJson<SignageAccessGroup[]>("access");
  const screens = useSignageJson<SignageScreen[]>("screens");
  const screenGroups = useSignageJson<SignageScreenGroup[]>("groups");
  const playlistFolders = useSignageJson<SignageFolder[]>("playlist-folders");
  const mediaFolders = useSignageJson<SignageFolder[]>("folders");

  if (groups.forbidden) return <p className="text-sm text-slate-600 dark:text-slate-300">Only a Signage admin can change these.</p>;
  const error = groups.error ?? screens.error ?? screenGroups.error ?? playlistFolders.error ?? mediaFolders.error;
  if (error) return <ErrorLine text={error} />;
  if (!groups.data || !screens.data || !screenGroups.data || !playlistFolders.data || !mediaFolders.data) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;

  const paths = (folders: SignageFolder[]): Choice[] => sortSignageFolders(folders).map((f) => ({ id: f.id, label: signageFolderPath(f.id, folders) }));
  const choices: Record<SignageAreaType, Choice[]> = {
    screen: screens.data.map((s) => ({ id: s.id, label: s.name })),
    screen_group: screenGroups.data.map((g) => ({ id: g.id, label: `${g.name} (${plural(g.screenCount, "screen")})` })),
    playlist_folder: paths(playlistFolders.data),
    media_folder: paths(mediaFolders.data),
  };
  const viewers = groups.data.filter((g) => g.tier === "user");
  const full = groups.data.filter((g) => g.tier !== "user");
  return (
    <div className="space-y-4">
      {viewers.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No group has the user level on Signage. A site admin gives it under Admin, Groups; the group then appears here.
        </p>
      ) : (
        viewers.map((g) => <GroupAreas key={g.id} group={g} choices={choices} onSaved={() => void groups.reload()} />)
      )}
      {full.length ? <p className="text-sm text-slate-600 dark:text-slate-300">Changing everything already: {full.map((g) => g.name).join(", ")}, and the site&apos;s admins.</p> : null}
    </div>
  );
}

function GroupAreas({ group, choices, onSaved }: { group: SignageAccessGroup; choices: Record<SignageAreaType, Choice[]>; onSaved: () => void }) {
  const id = useId();
  const saved = group.areas.map(keyOf);
  const [picked, setPicked] = useState<string[]>(saved);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const changed = picked.length !== saved.length || picked.some((k) => !saved.includes(k));

  async function save() {
    setBusy(true);
    setErr(null);
    setDone(false);
    try {
      const areas = picked.map((k) => ({ type: k.slice(0, k.indexOf(":")) as SignageAreaType, id: k.slice(k.indexOf(":") + 1) }));
      await sendJson(`/api/signage/access/${group.id}`, "PUT", { areas });
      setDone(true);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-h`} className="space-y-3 rounded-md border border-slate-300 p-4 dark:border-slate-800">
      <div>
        <h2 id={`${id}-h`} className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {group.name}
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {plural(group.memberCount, "member")}. {saved.length ? `May change ${plural(saved.length, "area")}.` : "Only looks."}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {KINDS.map((k) => (
          <fieldset key={k.type} className="min-w-0">
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">{k.title}</legend>
            <p className="text-xs text-slate-500 dark:text-slate-400">{choices[k.type].length ? k.hint : k.none}</p>
            <div className="mt-1 max-h-48 overflow-y-auto">
              {choices[k.type].map((c) => {
                const key = `${k.type}:${c.id}`;
                const on = picked.includes(key);
                return (
                  <label key={c.id} className="flex min-h-[28px] items-center gap-2 text-sm text-slate-800 dark:text-slate-100">
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0"
                      checked={on}
                      onChange={() => {
                        setDone(false);
                        setPicked(on ? picked.filter((x) => x !== key) : [...picked, key]);
                      }}
                    />
                    <span className="min-w-0 wrap-break-word">{c.label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <ErrorLine text={err} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primaryCls} disabled={busy || !changed} onClick={() => void save()}>
          Save<span className="sr-only"> {group.name}</span>
        </button>
        {changed ? (
          <button type="button" className={btnCls} disabled={busy} onClick={() => setPicked(saved)}>
            Undo changes<span className="sr-only"> to {group.name}</span>
          </button>
        ) : null}
        <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
          {done && !changed ? "Saved." : ""}
        </p>
      </div>
    </section>
  );
}
