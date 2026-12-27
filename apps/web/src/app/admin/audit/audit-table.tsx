"use client";

import { Fragment, useState } from "react";
import type { AuditEntry } from "@lampstand/shared";
import { useHydrated } from "@/lib/use-hydrated";

export function AuditTable({ items }: { items: AuditEntry[] }) {
  // Times are in this browser's zone and language: the server would draw others (React error 418).
  const hydrated = useHydrated();
  const [expanded, setExpanded] = useState<string | null>(null);

  if (items.length === 0) {
    return (
      <p className="rounded-md border border-slate-300 p-6 text-center text-sm text-slate-500 dark:text-slate-400 dark:border-slate-800">
        No audit entries match these filters.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-md border border-slate-300 dark:border-slate-800">
      <table className="w-full text-left text-sm" data-testid="audit-table">
        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400">
          <tr>
            <th className="px-3 py-2">When</th>
            <th className="px-3 py-2">Actor</th>
            <th className="px-3 py-2">Action</th>
            <th className="px-3 py-2">Resource</th>
            <th className="px-3 py-2">IP</th>
            <th className="px-3 py-2"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
          {items.map((e) => {
            const open = expanded === e.id;
            const hasDiff = e.before != null || e.after != null;
            return (
              <Fragment key={e.id}>
                <tr className="align-top">
                  <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                    {hydrated ? new Date(e.ts).toLocaleString() : "..."}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {e.actorEmail ?? <span className="text-slate-500 dark:text-slate-400">(system)</span>}
                    {e.apiTokenId ? (
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400" title="Made with an API token">
                        via token {e.apiTokenName ? <span className="font-medium">{e.apiTokenName}</span> : "(deleted)"}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{e.action}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {e.resourceType}
                    {e.resourceId ? (
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">{e.resourceId}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{e.ip ?? ""}</td>
                  <td className="px-3 py-2 text-right">
                    {hasDiff ? (
                      <button
                        type="button"
                        onClick={() => setExpanded(open ? null : e.id)}
                        aria-expanded={open}
                        className="text-xs text-brand-600 dark:text-brand-400 hover:underline"
                      >
                        {open ? "Hide" : e.before != null ? "Changes" : "Details"}
                      </button>
                    ) : null}
                  </td>
                </tr>
                {open && hasDiff ? (
                  <tr>
                    <td colSpan={6} className="bg-slate-50 px-3 py-3 dark:bg-slate-900">
                      <Details before={e.before} after={e.after} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SMALL = "text-xs font-semibold text-slate-600 dark:text-slate-400";
const BOX = "max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-white p-2 text-[11px] dark:bg-slate-950";

/**
 * An edit's `before` holds only the fields that changed, with their old values: they are listed beside the new ones. A
 * removal has no `after`; anything else (something new, an action) has only what the server answered.
 */
function Details({ before, after }: { before: unknown; after: unknown }) {
  if (isObject(before) && isObject(after)) {
    return (
      <div className="space-y-3">
        <table className="w-full table-fixed text-left text-xs" data-testid="audit-changes">
          <thead className={SMALL}>
            <tr>
              <th className="w-40 py-1 pr-2">Field</th>
              <th className="py-1 pr-2">Before</th>
              <th className="py-1">After</th>
            </tr>
          </thead>
          <tbody>
            {Object.keys(before).map((k) => (
              <tr key={k} className="align-top">
                <th scope="row" className="break-words py-1 pr-2 font-mono font-normal">
                  {k}
                </th>
                <td className="py-1 pr-2">
                  <pre className={BOX}>{fmt(before[k])}</pre>
                </td>
                <td className="py-1">
                  <pre className={BOX}>{fmt(after[k])}</pre>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <details>
          <summary className={`cursor-pointer ${SMALL}`}>Everything after the change</summary>
          <pre className={`mt-1 ${BOX}`}>{fmt(after)}</pre>
        </details>
      </div>
    );
  }
  return (
    <div>
      <p className={`mb-1 ${SMALL}`}>{after == null ? "What was removed" : "Recorded"}</p>
      <pre className={BOX}>{fmt(after ?? before)}</pre>
    </div>
  );
}

function fmt(v: unknown): string {
  if (v == null) return "(none)";
  if (typeof v === "string") return v === "" ? "(empty)" : v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}
