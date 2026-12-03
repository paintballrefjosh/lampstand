"use client";

import { sortSignageFolders, signageFolderPath, type SignageFolder } from "@lampstand/shared";
import { inputCls } from "./signage-ui";

export const TOP_LEVEL = "All media";

/** Pick a folder, or the top level (null). `exclude`: folders that cannot be chosen (a folder and its own subfolders). */
export function FolderSelect({ id, folders, value, onChange, exclude }: { id: string; folders: SignageFolder[]; value: string | null; onChange: (v: string | null) => void; exclude?: ReadonlySet<string> }) {
  return (
    <select id={id} className={inputCls} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{TOP_LEVEL} (top level)</option>
      {sortSignageFolders(folders)
        .filter((f) => !exclude?.has(f.id))
        .map((f) => (
          <option key={f.id} value={f.id}>
            {signageFolderPath(f.id, folders)}
          </option>
        ))}
    </select>
  );
}
