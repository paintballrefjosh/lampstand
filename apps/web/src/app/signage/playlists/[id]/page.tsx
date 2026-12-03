"use client";

import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Folder, ListVideo, Plus, Trash2, Upload } from "lucide-react";
import { SIGNAGE_LIMITS, expandSignagePlaylistItems, signageFolderMedia, signageFolderPath, type SignageFolder, type SignageMedia, type SignagePlaylist, type SignagePlaylistItemInput } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { GoneNotice } from "@/components/gone-notice";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { ErrorLine, Forbidden, Label, btnCls, dangerCls, inputCls, primaryCls, seconds, useSignagePerms } from "../../signage-ui";
import { UploadList, useFileDrop, useMediaUploads } from "../../media-upload";
import { MediaPicker } from "./media-picker";

/** One item being edited. What it looks like (name, picture, state) is read from the library as it is now. */
interface Row extends SignagePlaylistItemInput {
  key: string;
}

const newRow = (target: { mediaId: string | null; folderId: string | null }): Row => ({ key: `new-${target.mediaId ?? target.folderId}-${Math.random()}`, ...target, durationS: null, enabled: true, validFrom: null, validUntil: null });

/** Edit one playlist: order, each item's time and dates, and add from the media library. Saved as a whole. */
export default function SignagePlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const perms = useSignagePerms();
  const ids = { name: useId(), desc: useId(), dur: useId() };
  const [pl, setPl] = useState<SignagePlaylist | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "gone" | "forbidden">("loading");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [imageS, setImageS] = useState(8);
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [picking, setPicking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function take(p: SignagePlaylist) {
    setPl(p);
    setName(p.name);
    setDescription(p.description);
    setImageS(p.defaultImageDurationS);
    setRows(p.items.map((it) => ({ key: it.id, mediaId: it.mediaId, folderId: it.folderId, durationS: it.durationS, enabled: it.enabled, validFrom: it.validFrom, validUntil: it.validUntil })));
    setDirty(false);
  }

  useEffect(() => {
    fetch(`/api/signage/playlists/${id}`, { credentials: "same-origin", cache: "no-store" }).then(async (r) => {
      if (r.status === 404) return setState("gone");
      if (r.status === 403) return setState("forbidden");
      if (r.ok) {
        take((await r.json()) as SignagePlaylist);
        setState("ok");
      }
    });
  }, [id]);

  const change = (fn: (r: Row[]) => Row[]) => {
    setRows(fn);
    setDirty(true);
    setSaved(null);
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

  // Files dropped or chosen here go to the top level of the library and onto the end of this playlist.
  const fileRef = useRef<HTMLInputElement>(null);
  const { uploads, upload, busy: uploading, dismiss } = useMediaUploads((m) => {
    setMedia((all) => [...(all ?? []).filter((x) => x.id !== m.id), m]);
    change((r) => (r.length >= SIGNAGE_LIMITS.maxItems ? r : [...r, newRow({ mediaId: m.id, folderId: null })]));
  }, true);
  const drop = useFileDrop(perms.write, (files) => upload(files, null));

  const move = (i: number, d: number) =>
    change((r) => {
      const n = [...r];
      const [x] = n.splice(i, 1);
      n.splice(i + d, 0, x!);
      return n;
    });

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const body = {
        name: name.trim(),
        description,
        defaultImageDurationS: imageS,
        items: rows.map(({ mediaId, folderId, durationS, enabled, validFrom, validUntil }) => ({ mediaId, folderId, durationS, enabled, validFrom: validFrom || null, validUntil: validUntil || null })),
      };
      take(await sendJson<SignagePlaylist>(`/api/signage/playlists/${id}`, "PATCH", body));
      setSaved("Saved. Screens showing it get the change within a minute.");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Delete the playlist ${pl?.name}? Schedule entries that are over and used it are deleted with it.`)) return;
    try {
      await sendJson(`/api/signage/playlists/${id}`, "DELETE");
      router.push("/signage/playlists");
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (state === "forbidden") return <Forbidden />;
  if (state === "gone") return <GoneNotice what="playlist" backHref="/signage/playlists" backLabel="Playlists" />;
  if (!pl) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;
  const ro = !perms.write;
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
      return { name: signageFolderPath(r.folderId, folders) || "Folder", kind: "folder", thumb: inside.find((m) => m.hasThumb)?.id ?? null, detail: `Whole folder, ${inside.length} file${inside.length === 1 ? "" : "s"}` };
    }
    const m = byId.get(r.mediaId!);
    const what = m?.kind === "video" ? `Video, ${seconds(m.durationS ?? 0)}` : m?.kind === "image" ? "Picture" : "New file";
    const state = !m || m.status === "ready" ? "" : m.status === "uploaded" || m.status === "processing" ? " · converting" : ` · ${m.status}`;
    return { name: m?.name ?? "…", kind: m?.kind ?? null, thumb: m?.hasThumb ? m.id : null, detail: what + state };
  };

  return (
    <div {...drop.props} className={`space-y-6 rounded-md ${drop.dragging ? "outline-dashed outline-2 outline-offset-8 outline-brand-500" : ""}`}>
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href="/signage/playlists" className="inline-flex items-center gap-1 text-brand-600 hover:underline dark:text-brand-400">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Playlists
        </Link>
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageTitle icon={ListVideo}>{pl.name}</PageTitle>
        {!ro ? (
          <div className="flex gap-2">
            <button type="button" className={dangerCls} onClick={() => void remove()}>
              <Trash2 className="h-4 w-4" aria-hidden /> Delete
            </button>
            <button type="button" className={primaryCls} onClick={() => void save()} disabled={busy || uploading || !dirty || !name.trim()}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-[2fr_3fr_1fr]">
        <div>
          <Label htmlFor={ids.name}>Name</Label>
          <input id={ids.name} className={inputCls} value={name} disabled={ro} onChange={(e) => (setName(e.target.value), setDirty(true))} maxLength={120} />
        </div>
        <div>
          <Label htmlFor={ids.desc}>Description</Label>
          <input id={ids.desc} className={inputCls} value={description} disabled={ro} onChange={(e) => (setDescription(e.target.value), setDirty(true))} maxLength={1000} />
        </div>
        <div>
          <Label htmlFor={ids.dur}>Picture time (s)</Label>
          <input id={ids.dur} type="number" min={1} max={3600} className={inputCls} value={imageS} disabled={ro} onChange={(e) => (setImageS(Number(e.target.value) || 8), setDirty(true))} />
        </div>
      </div>

      <p className="text-sm text-slate-600 dark:text-slate-300">
        {rows.length} item{rows.length === 1 ? "" : "s"}, one loop {seconds(loop)}. Videos play their own length unless given a time (a shorter time cuts it, a longer one loops it).
      </p>
      {pl.warnings.length ? (
        <ul className="space-y-1 text-sm text-amber-800 dark:text-amber-300">
          {pl.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      ) : null}
      <ErrorLine text={err} />
      {saved ? <p className="text-sm text-emerald-700 dark:text-emerald-300">{saved}</p> : null}

      <ol className="space-y-2">
        {rows.map((r, i) => {
          const d = describe(r);
          return (
          <li key={r.key} className={`flex flex-wrap items-center gap-3 rounded-md border p-2 ${r.enabled ? "border-slate-300 dark:border-slate-800" : "border-dashed border-slate-300 opacity-80 dark:border-slate-700"}`}>
            <span className="w-6 text-right text-sm text-slate-500 dark:text-slate-400">{i + 1}</span>
            {d.thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/signage/media/${d.thumb}/thumb`} alt="" className="h-12 w-20 rounded object-cover" loading="lazy" />
            ) : (
              <span className="h-12 w-20 rounded bg-slate-200 dark:bg-slate-800" aria-hidden />
            )}
            <div className="min-w-[8rem] flex-1">
              <p className="flex items-center gap-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                {r.folderId ? <Folder className="h-4 w-4 shrink-0" aria-hidden /> : null}
                <span className="truncate">{d.name}</span>
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{d.detail}</p>
            </div>
            <label className="text-xs text-slate-600 dark:text-slate-300">
              {r.folderId ? "Picture time (s)" : "Time (s)"}
              <input
                type="number"
                min={1}
                max={86400}
                className={`${inputCls} w-24`}
                disabled={ro}
                value={r.durationS ?? ""}
                placeholder={d.kind === "video" ? "own" : String(imageS)}
                onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, durationS: e.target.value ? Number(e.target.value) : null } : y)))}
              />
            </label>
            <label className="text-xs text-slate-600 dark:text-slate-300">
              From
              <input type="date" className={inputCls} disabled={ro} value={r.validFrom ?? ""} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, validFrom: e.target.value || null } : y)))} />
            </label>
            <label className="text-xs text-slate-600 dark:text-slate-300">
              Until
              <input type="date" className={inputCls} disabled={ro} value={r.validUntil ?? ""} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, validUntil: e.target.value || null } : y)))} />
            </label>
            <label className="inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" disabled={ro} checked={r.enabled} onChange={(e) => change((x) => x.map((y) => (y.key === r.key ? { ...y, enabled: e.target.checked } : y)))} /> On
            </label>
            {!ro ? (
              <div className="flex gap-1">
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
              <Plus className="h-4 w-4" aria-hidden /> Add pictures or videos
            </button>
            <button type="button" className={btnCls} onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" aria-hidden /> Upload to this playlist
            </button>
            <span className="text-sm text-slate-500 dark:text-slate-400">or drop files anywhere on this page. They are kept at the top level of the Media page.</span>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/*,video/*"
              className="sr-only"
              aria-label="Choose files to upload to this playlist"
              onChange={(e) => {
                if (e.target.files?.length) upload(e.target.files, null);
                e.target.value = "";
              }}
            />
          </div>
          <UploadList uploads={uploads} onDismiss={dismiss} />
        </div>
      ) : null}
      {dirty && !ro ? <p className="text-sm text-slate-600 dark:text-slate-300">Changes are not saved yet.</p> : null}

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
