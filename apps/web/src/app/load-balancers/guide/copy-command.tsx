"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** A command to copy onto a node. The text stays selectable when the clipboard is not available (plain HTTP). */
export function CopyCommand({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy() {
    setFailed(false);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="relative">
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-md bg-slate-900 p-3 pr-12 font-mono text-xs leading-relaxed text-slate-100 dark:bg-slate-950">
        <code>{command}</code>
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy: ${label}`}
        className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-600 bg-slate-800 text-slate-100 hover:bg-slate-700"
      >
        {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
      </button>
      <p role="status" className="mt-1 text-xs text-slate-600 dark:text-slate-300">
        {copied ? "Copied." : failed ? "Copying is not available here. Select the command and copy it." : ""}
      </p>
    </div>
  );
}
