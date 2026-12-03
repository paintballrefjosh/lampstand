"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/clipboard";

/** A command to copy onto a node. The text stays selectable in case the browser refuses to copy. */
export function CopyCommand({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy() {
    setFailed(false);
    if (!(await copyText(command))) {
      setFailed(true);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="relative">
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-md border border-slate-400 bg-slate-900 p-3 pr-12 font-mono text-xs leading-relaxed text-slate-100 dark:border-slate-600 dark:bg-slate-950">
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
