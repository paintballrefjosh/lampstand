"use client";

import { useCallback, useState } from "react";
import type { LbCluster, LbClusterDifferences } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { loadJson, readProblem, when, type Loaded } from "./api";

/** How the nodes of one cluster differ in their configuration. Read every minute while the page is visible. */
export function ClusterDifferences({ cluster }: { cluster: LbCluster }) {
  const [res, setRes] = useState<Loaded<LbClusterDifferences> | null>(null);
  const enabled = cluster.nodes.length >= 2;
  const load = useCallback(async () => setRes(await loadJson<LbClusterDifferences>(`/api/load-balancers/clusters/${cluster.id}/differences`)), [cluster.id]);
  usePoll(load, 60_000, { enabled });

  if (!enabled) return null;
  const nameOf = (id: string) => cluster.nodes.find((n) => n.id === id)?.name ?? "Unknown node";

  return (
    <section aria-labelledby="lb-differences" className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
      <h2 id="lb-differences" className="text-base font-semibold">
        Differences between nodes
      </h2>
      {res === null ? <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">Comparing nodes…</p> : null}
      {res?.kind === "error" ? (
        <p role="status" className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          Not available: {readProblem(res)}
        </p>
      ) : null}
      {res?.kind === "ok" ? (
        <div className="mt-2 space-y-3 text-sm">
          <p className="text-xs text-slate-500 dark:text-slate-400">Read {when(res.data.fetchedAt)}</p>
          {!res.data.comparable ? (
            <p>Fewer than two nodes could be read, so nothing can be compared yet.</p>
          ) : res.data.identical ? (
            <p>The configuration is the same on every node read.</p>
          ) : (
            <p>
              {res.data.differences.length} section{res.data.differences.length === 1 ? " differs" : "s differ"} between nodes. Differences are shown here; nothing is changed
              automatically.
            </p>
          )}
          {res.data.errors.length ? (
            <ul className="space-y-1 text-amber-800 dark:text-amber-300">
              {res.data.errors.map((e) => (
                <li key={e.nodeId}>
                  {nameOf(e.nodeId)} could not be read: {e.message}
                </li>
              ))}
            </ul>
          ) : null}
          {res.data.differences.length ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">Highlighted lines, marked with &ne;, are not the same on the other node.</p>
          ) : null}
          {res.data.differences.map((d) => (
            <details key={d.section} className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
              <summary className="cursor-pointer font-mono text-xs font-medium">{d.section}</summary>
              <div className="mt-2 grid gap-3 md:grid-cols-2">
                {d.nodes.map((n) => (
                  <div key={n.nodeId} className="min-w-0">
                    <p className="text-xs font-medium">{nameOf(n.nodeId)}{n.present ? "" : " (section missing)"}</p>
                    <pre tabIndex={0} aria-label={`${d.section} on ${nameOf(n.nodeId)}`} className="mt-1 max-h-72 overflow-auto rounded-md bg-slate-100 p-2 font-mono text-xs dark:bg-slate-950">
                      {n.present ? <ConfigLines text={n.text} changed={n.changedLines} /> : "Not present on this node."}
                    </pre>
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** A section's lines, those that differ highlighted and marked (the color is never the only signal). */
function ConfigLines({ text, changed }: { text: string; changed: number[] }) {
  const differs = new Set(changed);
  return (
    <span className="block w-max min-w-full">
      {text.split("\n").map((line, i) => (
        <span key={i} className={`block ${differs.has(i) ? "bg-amber-200 text-slate-900 dark:bg-amber-900/60 dark:text-amber-50" : ""}`}>
          <span aria-hidden="true" className="inline-block w-4 select-none text-center">
            {differs.has(i) ? "\u2260" : ""}
          </span>
          {differs.has(i) ? <span className="sr-only">differs: </span> : null}
          {line}
        </span>
      ))}
    </span>
  );
}
