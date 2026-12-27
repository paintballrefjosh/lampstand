"use client";

import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Folder, ListVideo, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { SIGNAGE_LIMITS, expandSignagePlaylistItems, mayChangeInSignageFolder, signageFolderMedia, signageFolderPath, sortSignageFolders, type SignageFolder, type SignageMedia, type SignagePlaylist, type SignagePlaylistItemInput } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { GoneNotice } from "@/components/gone-notice";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { ErrorLine, Forbidden, Label, btnCls, dangerCls, inputCls, primaryCls, seconds, useSignagePerms } from "../../signage-ui";
import { UploadList, useFileDrop, useMediaUploads } from "../../media-upload";
import { FolderSelect } from "../../media-folders";
import { MediaPicker } from "./media-picker";
import { PlaylistModal } from "./playlist-modal";
import { useItemSaving } from "./use-item-saving";
import { useMediaPreview } from "../media-preview";

/** One item being edited. What it looks like (name, picture, state) is read from the library as it is now. */
interface Row extends SignagePlaylistItemInput {
  key: string;
}

const newRow = (target: { mediaId: string | null; folderId: string | null }): Row => ({ key: `new-${target.mediaId ?? target.folderId}-${Math.random()}`, ...target, durationS: null, enabled: true, validFrom: null, validUntil: null, sound: false });

/** Edit one playlist: order, each item's time and dates, and add from the media library. Item changes save as they are made. */
export default function SignagePlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const perms = useSignagePerms();
  const [pl, setPl] = useState<SignagePlaylist | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "gone" | "forbidden">("loading");
  const [rows, setRows] = useState<Row[]>([]);
  // The latest rows, for changes made one after another and for saving.
  const rowsRef = useRef<Row[]>([]);
  const preview = useMediaPreview();
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const saving = useItemSaving(async () => {
    const items = rowsRef.current.map(({ mediaId, folderId, durationS, enabled, validFrom, validUntil, sound }) => ({ mediaId, folderId, durationS, enabled, validFrom: validFrom || null, validUntil: validUntil || null, sound }));
    // The rows on screen stay as they are: only the name, warnings and so on are taken from the answer.
    setPl(await sendJson<SignagePlaylist>(`/api/signage/playlists/${id}`, "PATCH", { items }));
  });

  useEffect(() => {
    fetch(`/api/signage/playlists/${id}`, { credentials: "same-origin", cache: "no-store" }).then(async (r) => {
      if (r.status === 404) return setState("gone");
      if (r.status === 403) return setState("forbidden");
      if (r.ok) {
        const p = (await r.json()) as SignagePlaylist;
        rowsRef.current = p.items.map((it) => ({ key: it.id, mediaId: it.mediaId, folderId: it.folderId, durationS: it.durationS, enabled: it.enabled, validFrom: it.validFrom, validUntil: it.validUntil, sound: it.sound }));
        setRows(rowsRef.current);
        setPl(p);
        setState("ok");
      }
    });
  }, [id]);

  /** `typed`: a value still being typed, saved after a pause or when the field is left. */
  const change = (fn: (r: Row[]) => Row[], typed = false) => {
    rowsRef.current = fn(rowsRef.current);
    setRows(rowsRef.current);
    saving.changed(typed);
  };
  const [media, setMedia] = useState<SignageMedia[] | null>(null);
  const [folders, setFolders] = useState<SignageFolder[]>([]);
  const loadLibrary = useCallback(async () => {
    const opts: RequestInit = { credentials: "same-origin", cache: "no-store" };
    const [m, f] = await Promise.all([fetch("/api/signage/media", opts), fetch("/api/signage/folders", opts)]);
    if (f.ok) setFolders((await f.json()) as SignageFolder[]);
    if (m.ok) setMedia((await m.json()) as SignageMedia[]);
  }, []);
  usePoll(loadLibrary, media?.some((m) => m.status === "uploaded" || m.status === "processing") ? 4_000 : 30_000);

  const ro = !pl || !mayChangeInSignageFolder(perms.scope, "playlist", pl.folderId);
  // Files dropped or chosen here go to the top level of the library (someone who may change only some folders: one of
  // theirs) and onto the end of this playlist.
  const mine = perms.scope.all ? null : sortSignageFolders(folders.filter((f) => perms.scope.mediaFolders.includes(f.id)));
  const [uploadTo, setUploadTo] = useState<string | null>(null);
  const uploadFolder = mine ? (uploadTo ?? mine[0]?.id ?? null) : null;
  const canUpload = !ro && (!mine || uploadFolder !== null);
  const uploadToId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const { uploads, upload, busy: uploading, dismiss } = useMediaUploads((m) => {
    setMedia((all) => [...(all ?? []).filter((x) => x.id !== m.id), m]);
    change((r) => (r.length >= SIGNAGE_LIMITS.maxItems ? r : [...r, newRow({ mediaId: m.id, folderId: null })]));
  }, true);
  const drop = useFileDrop(canUpload, (files) => upload(files, uploadFolder));

  const move = (i: number, d: number) =>
    change((r) => {
      const n = [...r];
      const [x] = n.splice(i, 1);
      n.splice(i + d, 0, x!);
      return n;
    });

  if (state === "forbidden") return <Forbidden />;
  if (state === "gone") return <GoneNotice what="playlist" backHref="/signage/playlists" backLabel="Playlists" />;
  if (!pl) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;
  const imageS = pl.defaultImageDurationS;
  const byId = new Map((media ?? []).map((m) => [m.id, m]));
  const loop = expandSignagePlaylistItems(rows, folders, media ?? [])
    .filter((r) => r.enabled)
    .reduce((n, r) => {
      const m = byId.get(r.mediaId);
      return n + (r.durationS ?? (m?.kind === "video" ? (m.durationS ?? 0) : imageS));
    }, 0);
  const describe = (r: Row) => {
    if (r.folderId) {
      const inside = signageFolderMedia(r.folderId, folders, media ?? []);
      const empty = media !== null && inside.length === 0;
      return { name: signageFolderPath(r.folderId, folders) || "Folder", kind: "folder", empty, silent: false, thumb: inside.find((m) => m.hasThumb)?.id ?? null, detail: empty ? "Empty folder: nothing plays from it until files are added" : `Whole folder, ${inside.length} file${inside.length === 1 ? "" : "s"}` };
    }
    const m = byId.get(r.mediaId!);
    const what = m?.kind === "video" ? `Video, ${seconds(m.durationS ?? 0)}` : m?.kind === "image" ? "Picture" : "New file";
    const state = !m || m.status === "ready" ? "" : m.status === "uploaded" || m.status === "processing" ? " · converting" : ` · ${m.status}`;
    return { name: m?.name ?? "…", kind: m?.kind ?? null, empty: false, silent: m?.kind === "video" && m.status === "ready" && !m.hasAudio, thumb: m?.hasThumb ? m.id : null, detail: what + state + (m?.kind === "video" && m.hasAudio ? " · has sound" : "") };
  };

  return (
    <div {...drop.props} className={`space-y-6 rounded-md ${drop.dragging ? "outline-dashed outline-2 outline-offset-8 outline-brand-500" : ""}`}>
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href="/signage/playlists" className="inline-flex items-center gap-1 text-brand-600 hover:underline dark:text-brand-400">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Playlists
        </Link>
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={ListVideo}>{pl.name}</PageTitle>
          {pl.description ? <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{pl.description}</p> : null}
        </div>
        {!ro ? (
          <button type="button" className={btnCls} onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" aria-hidden /> Edit
          </button>
        ) : null}
      </div>

      <p className="text-sm text-slate-600 dark:text-slate-300">
        {rows.length} item{rows.length === 1 ? "" : "s"}, one loop {seconds(loop)}. Pictures show for {imageS} s unless given a time. Videos play their own length unless given a time (a shorter time cuts it, a longer one loops it).
      </p>
      {pl.warnings.length ? (
        <ul className="space-y-1 text-sm text-amber-800 dark:text-amber-300">
          {pl.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}
      {!ro ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status" className="text-slate-600 dark:text-slate-300">
            {saving.state === "saving" ? "Saving…" : saving.state === "saved" ? "Saved. Screens showing it get the change within a minute." : "Changes are saved as you make them."}
          </p>
        </div>
      ) : null}
      {saving.error ? (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorLine text={`Not saved: ${saving.error}`} />
          <button type="button" className={btnCls} onClick={saving.retry}>
            Try again
          </button>
        </div>
      ) : null}

      <ol className="space-y-2">
        {rows.map((r, i) => {
          const d = describe(r);
          const shown = d.thumb ? byId.get(d.thumb) : undefined;
          return (
          <li key={r.key} className={`flex flex-wrap items-center gap-3 rounded-md border p-2 ${r.enabled ? "border-slate-300 dark:border-slate-800" : "border-dashed border-slate-300 opacity-80 dark:border-slate-700"}`}>
            <span className="w-6 shrink-0 text-right text-sm text-slate-500 dark:text-slate-400">{i + 1}</span>
            {d.thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img {...(shown ? preview.bind({ key: r.key, name: d.name, detail: d.detail, media: shown }) : {})} src={`/api/signage/media/${d.thumb}/thumb`} alt="" className="h-20.25 w-36 shrink-0 rounded-sm object-cover" loading="lazy" />
            ) : (
              <span className="h-20.25 w-36 shrink-0 rounded-sm bg-slate-200 dark:bg-slate-800" aria-hidden />
            )}
            <div className="min-w-32 flex-1">
              <p className="flex items-center gap-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                {r.folderId ? <Folder className="h-4 w-4 shrink-0" aria-hidden /> : null}
                <span className="line-clamp-2 break-words">{d.name}</span>
              </p>
              <p className={`text-xs ${d.empty ? "text-amber-800 dark:text-amber-300" : "text-slate-500 dark:text-slate-400"}`}>{d.detail}</p>
            </div>
            {/* These columns have fixed widths, and the sound one is there when empty, so they line up from row to row. */}
            <div className="w-22 shrink-0 text-xs text-slate-600 dark:text-slate-300">
              {d.kind === "video" || r.folderId ? (
                <label title={d.silent ? "This video has no sound: it was stored before sound was kept. Upload it again to get it." : undefined}>
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    <input type="checkbox" disabled={ro || d.silent} checked={r.sound && !d.silent} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, sound: e.target.checked } : y)))} /> Play sound
                  </span>
                  {d.silent ? <span className="block text-slate-500 dark:text-slate-400">(none in file)</span> : null}
                </label>
              ) : null}
            </div>
            <label className="block w-24 shrink-0 text-xs text-slate-600 dark:text-slate-300">
              {r.folderId ? "Picture time (s)" : "Time (s)"}
              <input
                type="number"
                min={1}
                max={86400}
                className={inputCls}
                disabled={ro}
                value={r.durationS ?? ""}
                placeholder={d.kind === "video" ? "own" : String(imageS)}
                onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, durationS: e.target.value ? Number(e.target.value) : null } : y)), true)}
                onBlur={saving.flush}
              />
            </label>
            <label className="block w-35 shrink-0 text-xs text-slate-600 dark:text-slate-300">
              From
              <input type="date" className={inputCls} disabled={ro} value={r.validFrom ?? ""} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, validFrom: e.target.value || null } : y)), true)} onBlur={saving.flush} />
            </label>
            <label className="block w-35 shrink-0 text-xs text-slate-600 dark:text-slate-300">
              Until
              <input type="date" className={inputCls} disabled={ro} value={r.validUntil ?? ""} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, validUntil: e.target.value || null } : y)), true)} onBlur={saving.flush} />
            </label>
            <div className="flex w-20 shrink-0 justify-center">
              <button
                type="button"
                disabled={ro}
                aria-label={`${r.enabled ? "Enabled" : "Disabled"}: ${d.name}`}
                title={ro ? undefined : r.enabled ? "Shown on screens. Click to disable it." : "Left out. Click to enable it."}
                onClick={() => change((x) => x.map((y) => (y.key === r.key ? { ...y, enabled: !y.enabled } : y)))}
                className={`min-h-[24px] rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  r.enabled
                    ? "bg-emerald-100 text-emerald-800 enabled:hover:bg-emerald-200 dark:bg-emerald-900 dark:text-emerald-200 dark:enabled:hover:bg-emerald-800"
                    : "bg-slate-200 text-slate-700 enabled:hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-200 dark:enabled:hover:bg-slate-600"
                }`}
              >
                {r.enabled ? "Enabled" : "Disabled"}
              </button>
            </div>
            {!ro ? (
              <div className="flex shrink-0 gap-1">
                <button type="button" className={btnCls} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${d.name} up`}>
                  <ArrowUp className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" className={btnCls} disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${d.name} down`}>
                  <ArrowDown className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" className={dangerCls} onClick={() => change((x) => x.filter((y) => y.key !== r.key))} aria-label={`Remove ${d.name} from the playlist`}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ) : null}
          </li>
          );
        })}
      </ol>
      {!ro ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnCls} onClick={() => setPicking(true)}>
              <Plus className="h-4 w-4" aria-hidden /> Add media from library
            </button>
            {canUpload ? (
              <>
                <button type="button" className={btnCls} onClick={() => fileRef.current?.click()}>
                  <Upload className="h-4 w-4" aria-hidden /> Upload to this playlist
                </button>
                <span className="text-sm text-slate-500 dark:text-slate-400">or drop files anywhere on this page. {mine ? "They are kept in the media folder" : "They are kept at the top level of the Media page."}</span>
                {mine ? (
                  <span className="w-56">
                    <label htmlFor={uploadToId} className="sr-only">
                      Media folder for uploads
                    </label>
                    <FolderSelect id={uploadToId} folders={folders} value={uploadFolder} onChange={setUploadTo} only={perms.scope.mediaFolders} />
                  </span>
                ) : null}
              </>
            ) : null}
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/*,video/*"
              className="sr-only"
              aria-label="Choose files to upload to this playlist"
              onChange={(e) => {
                if (e.target.files?.length) upload(e.target.files, uploadFolder);
                e.target.value = "";
              }}
            />
          </div>
          <UploadList uploads={uploads} onDismiss={dismiss} />
        </div>
      ) : null}
      {preview.card}
      {editing ? (
        <PlaylistModal
          playlist={pl}
          only={perms.scope.all ? undefined : perms.scope.playlistFolders}
          onClose={() => setEditing(false)}
          onSaved={(p) => {
            setPl(p);
            setEditing(false);
          }}
          onDelete={async () => {
            saving.cancel();
            await sendJson(`/api/signage/playlists/${id}`, "DELETE");
            router.push("/signage/playlists");
          }}
        />
      ) : null}

      {picking ? (
        <MediaPicker
          media={media}
          folders={folders}
          already={new Set(rows.map((r) => r.mediaId ?? r.folderId!))}
          onClose={() => setPicking(false)}
          onPick={(picks) => {
            change((r) => [...r, ...picks.map(newRow)].slice(0, SIGNAGE_LIMITS.maxItems));
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}
