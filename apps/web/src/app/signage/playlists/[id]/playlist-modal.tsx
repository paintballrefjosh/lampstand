"use client";

import { useId, useState } from "react";
import { Trash2 } from "lucide-react";
import type { SignageFolder, SignagePlaylist } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal } from "../../../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Label, btnCls, dangerCls, inputCls, primaryCls, useSignageJson } from "../../signage-ui";
import { FolderSelect, PLAYLISTS_TOP } from "../../media-folders";

/** A playlist's name, folder, description and default picture time, and deleting it. */
export function PlaylistModal({ playlist, only, onClose, onSaved, onDelete }: { playlist: SignagePlaylist; /** The folders the person may change; left out = all. */ only?: readonly string[]; onClose: () => void; onSaved: (p: SignagePlaylist) => void; onDelete: () => Promise<void> }) {
  const ids = { name: useId(), desc: useId(), dur: useId(), folder: useId() };
  const folders = useSignageJson<SignageFolder[]>("playlist-folders");
  const [folderId, setFolderId] = useState(playlist.folderId);
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description);
  const [imageS, setImageS] = useState(String(playlist.defaultImageDurationS));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try {
      await work();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Edit playlist" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => onSaved(await sendJson<SignagePlaylist>(`/api/signage/playlists/${playlist.id}`, "PATCH", { name: name.trim(), description, defaultImageDurationS: Number(imageS), folderId })));
        }}
      >
        <div>
          <Label htmlFor={ids.name}>Name</Label>
          <input id={ids.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <div>
          <Label htmlFor={ids.desc}>Description</Label>
          <input id={ids.desc} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </div>
        {folders.data?.length ? (
          <div>
            <Label htmlFor={ids.folder}>Folder</Label>
            <FolderSelect id={ids.folder} folders={folders.data} value={folderId} onChange={setFolderId} only={only} top={PLAYLISTS_TOP} />
          </div>
        ) : null}
        <div>
          <Label htmlFor={ids.dur}>Default picture time (s)</Label>
          <input id={ids.dur} type="number" min={1} max={3600} step="any" className={inputCls} value={imageS} onChange={(e) => setImageS(e.target.value)} required />
        </div>
        <ErrorLine text={err} />
        <div className="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            className={dangerCls}
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Delete the playlist ${playlist.name}? Schedule entries that are over and used it are deleted with it.`)) void run(onDelete);
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden /> Delete playlist
          </button>
          <div className="flex gap-2">
            <button type="button" className={btnCls} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={primaryCls} disabled={busy || !name.trim()}>
              Save
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
