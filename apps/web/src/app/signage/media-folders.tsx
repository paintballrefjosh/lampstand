"use client";

import { useId, useState } from "react";
import { sortSignageFolders, signageFolderPath, signageFolderSubtree, type SignageFolder } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal } from "../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Label, btnCls, inputCls, primaryCls } from "./signage-ui";

export const TOP_LEVEL = "All media";
export const PLAYLISTS_TOP = "All playlists";

/**
 * Pick a folder, or the top level (null). `exclude`: folders that cannot be chosen (a folder and its own subfolders).
 * `only`: the folders the person may change (then there is no top level); left out for someone who may change everything.
 */
export function FolderSelect({
  id,
  folders,
  value,
  onChange,
  exclude,
  only,
  top = TOP_LEVEL,
}: {
  id: string;
  folders: SignageFolder[];
  value: string | null;
  onChange: (v: string | null) => void;
  exclude?: ReadonlySet<string>;
  only?: readonly string[];
  top?: string;
}) {
  return (
    <select id={id} className={inputCls} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} required={!!only}>
      {only ? (
        <option value="" disabled>
          Pick a folder
        </option>
      ) : (
        <option value="">{top} (top level)</option>
      )}
      {sortSignageFolders(folders)
        .filter((f) => !exclude?.has(f.id) && (!only || only.includes(f.id)))
        .map((f) => (
          <option key={f.id} value={f.id}>
            {signageFolderPath(f.id, folders)}
          </option>
        ))}
    </select>
  );
}

/** Add, rename or move a folder. `endpoint`: `folders` (media) or `playlist-folders`. */
export function FolderModal({
  folder,
  parent,
  folders,
  only,
  endpoint = "folders",
  top,
  onClose,
  onSaved,
}: {
  folder: SignageFolder | null;
  parent: string | null;
  folders: SignageFolder[];
  only?: readonly string[];
  endpoint?: "folders" | "playlist-folders";
  top?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ids = { name: useId(), parent: useId() };
  const [name, setName] = useState(folder?.name ?? "");
  const [parentId, setParentId] = useState(folder ? folder.parentId : parent);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sendJson(`/api/signage/${endpoint}${folder ? `/${folder.id}` : ""}`, folder ? "PATCH" : "POST", { name: name.trim(), parentId });
      onSaved();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }
  return (
    <Modal title={folder ? "Rename or move folder" : "New folder"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={ids.name}>Name</Label>
          <input id={ids.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <div>
          <Label htmlFor={ids.parent}>Inside</Label>
          <FolderSelect id={ids.parent} folders={folders} value={parentId} onChange={setParentId} only={only} top={top} exclude={folder ? signageFolderSubtree(folder.id, folders) : undefined} />
        </div>
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
