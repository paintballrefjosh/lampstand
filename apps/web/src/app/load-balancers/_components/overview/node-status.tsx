"use client";

import { useCallback, useState } from "react";
import type { LbNodeConfig, LbNodeStatus } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { loadJson, readProblem, when, type Loaded } from "./api";

/** HAProxy's own words for a server or frontend, shown as they are with the common ones spelled plainly. */
function statusText(s: string): string {
  const map: Record<string, string> = { up: "Up", down: "Down", maint: "Maintenance", drain: "Draining", "no check": "No check" };
  return map[s.toLowerCase()] ?? s;
}

/** What HAProxy reports now: each frontend and each backend with its servers. Polls while the page is visible. */
export function NodeStatusPanel({ nodeId }: { nodeId: string }) {
  const [res, setRes] = useState<Loaded<LbNodeStatus> | null>(null);
  const load = useCallback(async () => setRes(await loadJson<LbNodeStatus>(`/api/load-balancers/nodes/${nodeId}/status`)), [nodeId]);
  usePoll(load, 30_000);

  if (res === null) return <p className="text-sm text-slate-500 dark:text-slate-400">Reading status…</p>;
  if (res.kind === "error") {
    return (
      <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
        Status is not available: {readProblem(res)}
      </p>
    );
  }
  const s = res.data;
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-slate-500 dark:text-slate-400">Read {when(s.fetchedAt)}</p>
      <div>
        <h4 className="font-medium">Frontends</h4>
        {s.frontends.length === 0 ? (
          <p className="text-slate-600 dark:text-slate-300">No frontends.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {s.frontends.map((f) => (
              <li key={f.name} className="flex flex-wrap justify-between gap-2">
                <span className="font-mono text-xs">{f.name}</span>
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {statusText(f.status)}
                  {f.sessions !== null ? `, ${f.sessions} session${f.sessions === 1 ? "" : "s"}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="font-medium">Backends</h4>
        {s.backends.length === 0 ? (
          <p className="text-slate-600 dark:text-slate-300">No backends.</p>
        ) : (
          <ul className="mt-1 space-y-2">
            {s.backends.map((b) => (
              <li key={b.name}>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-mono text-xs">{b.name}</span>
                  <span className="text-xs text-slate-600 dark:text-slate-300">{statusText(b.status)}</span>
                </div>
                <ul className="ml-3 mt-1 space-y-0.5">
                  {b.servers.map((sv) => (
                    <li key={sv.name} className="flex flex-wrap justify-between gap-2 text-xs">
                      <span className="font-mono">
                        {sv.name} {sv.address}
                        {sv.port !== null ? `:${sv.port}` : ""}
                      </span>
                      <span>{statusText(sv.status)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The configuration HAProxy is running with (passwords and keys already hidden by the API). Read when opened. */
export function NodeConfigPanel({ nodeId }: { nodeId: string }) {
  const [res, setRes] = useState<Loaded<LbNodeConfig> | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setRes(await loadJson<LbNodeConfig>(`/api/load-balancers/nodes/${nodeId}/config`));
    setLoading(false);
  }, [nodeId]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          {res === null ? "Read configuration" : loading ? "Reading…" : "Read again"}
        </button>
        {res?.kind === "ok" ? (
          <span className="text-xs text-slate-600 dark:text-slate-300">
            Version {res.data.version}, read {when(res.data.fetchedAt)}. Passwords and keys are hidden.
          </span>
        ) : null}
      </div>
      {res?.kind === "error" ? (
        <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
          Configuration is not available: {readProblem(res)}
        </p>
      ) : null}
      {res?.kind === "ok" ? (
        <pre tabIndex={0} aria-label="haproxy.cfg as read from the node" className="max-h-96 overflow-auto rounded-md bg-slate-100 p-3 font-mono text-xs leading-relaxed dark:bg-slate-950">
          {res.data.text}
        </pre>
      ) : null}
    </div>
  );
}
