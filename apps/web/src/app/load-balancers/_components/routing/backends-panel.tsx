"use client";

import { useState } from "react";
import { CircleCheck, CircleHelp, CircleMinus, CircleX, Pencil, Plus, Trash2 } from "lucide-react";
import type { LbBackend, LbServerStateResult } from "@lampstand/shared";
import { lbCall } from "./lb-client";
import { BackendDialog } from "./backend-dialog";
import { backendHealth, type BackendHealth, type NodeHealth } from "./lb-logic";
import { lbBtnPrimary, lbBtnSecondary, lbError, lbIconBtn, lbMuted, lbOk, lbTable, lbTableWrap, lbTd, lbTh } from "./lb-ui";

const BALANCE_LABEL: Record<string, string> = {
  roundrobin: "Round robin",
  leastconn: "Least connections",
  source: "Source address",
  first: "First available",
};

const STATE_LABEL = { ready: "Ready", drain: "Drain", maint: "Maintenance" } as const;

const HEALTH_ICON = {
  up: { Icon: CircleCheck, color: "text-emerald-600 dark:text-emerald-400" },
  down: { Icon: CircleX, color: "text-rose-600 dark:text-rose-400" },
  unchecked: { Icon: CircleMinus, color: "text-slate-500 dark:text-slate-400" },
  unknown: { Icon: CircleHelp, color: "text-slate-500 dark:text-slate-400" },
} as const;

/** The mark and, beside it, the same thing in words (the color is never the only signal). */
function HealthLine({ health }: { health: BackendHealth }) {
  const { Icon, color } = HEALTH_ICON[health.state];
  return (
    <div className="mt-1 flex items-start gap-1.5">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} aria-hidden />
      <span className={lbMuted}>{health.text}</span>
    </div>
  );
}

export function BackendsPanel({
  clusterId,
  backends,
  health,
  canChange,
  canOperate,
  onChanged,
}: {
  clusterId: string;
  backends: LbBackend[];
  /** null until the nodes have answered. */
  health: NodeHealth[] | null;
  canChange: boolean;
  canOperate: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<LbBackend | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function remove(b: LbBackend) {
    if (!window.confirm(`Delete the backend ${b.name}? It cannot be deleted while an endpoint uses it.`)) return;
    setError(null);
    setNotice(null);
    const res = await lbCall<{ id: string }>("DELETE", `backends/${b.id}`);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(`Deleted ${b.name}. Review and apply to remove it from the nodes.`);
    onChanged();
  }

  async function setState(b: LbBackend, server: string, state: "ready" | "drain" | "maint") {
    const key = `${b.name}/${server}/${state}`;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    const res = await lbCall<LbServerStateResult>("POST", `clusters/${clusterId}/servers/state`, { backend: b.name, server, state });
    setBusyKey(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    const failed = res.data.nodes.filter((n) => !n.ok);
    if (failed.length) {
      setError(`${server} in ${b.name} was not set on ${failed.length} node${failed.length === 1 ? "" : "s"}: ${failed.map((n) => n.error ?? "unknown error").join("; ")}`);
    } else {
      setNotice(`${server} in ${b.name} is now ${STATE_LABEL[state].toLowerCase()} on every node.`);
    }
    onChanged();
  }

  return (
    <section aria-labelledby="lb-backends-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="lb-backends-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Backends
          </h2>
          <p className={lbMuted}>The servers behind each address. An endpoint sends traffic to one backend.</p>
        </div>
        {canChange ? (
          <button type="button" className={lbBtnPrimary} onClick={() => setEditing(null)}>
            <Plus className="mr-1 inline h-4 w-4" aria-hidden /> Add backend
          </button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className={lbError}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className={lbOk}>
          {notice}
        </p>
      ) : null}

      {backends.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No backends yet.{canChange ? " Add one, then point an endpoint at it." : ""}
        </p>
      ) : (
        <div className={lbTableWrap} tabIndex={0} role="region" aria-label="Backends, scrolls sideways on small screens">
          <table className={lbTable}>
            <caption className="sr-only">Backends of this cluster</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={lbTh}>
                  Backend
                </th>
                <th scope="col" className={lbTh}>
                  Balancing and check
                </th>
                <th scope="col" className={lbTh}>
                  Servers
                </th>
                {canChange ? (
                  <th scope="col" className={lbTh}>
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {backends.map((b) => (
                <tr key={b.id}>
                  <td className={lbTd}>
                    <span className="font-medium">{b.name}</span>
                    <HealthLine health={health ? backendHealth(b, health) : { state: "unknown", text: "Checking…" }} />
                    {b.tls.enabled ? <div className={lbMuted}>HTTPS to servers{b.tls.verify ? "" : ", not verified"}</div> : null}
                  </td>
                  <td className={lbTd}>
                    <div>{BALANCE_LABEL[b.balance] ?? b.balance}</div>
                    <div className={lbMuted}>
                      {b.healthCheck.type === "none"
                        ? "No health check"
                        : b.healthCheck.type === "tcp"
                          ? `TCP check every ${b.healthCheck.intervalSec}s`
                          : `HTTP ${b.healthCheck.path} every ${b.healthCheck.intervalSec}s`}
                    </div>
                  </td>
                  <td className={lbTd}>
                    <ul className="space-y-2">
                      {b.servers.map((s) => (
                        <li key={s.name} className="flex flex-wrap items-center gap-2">
                          <span>
                            {s.name}{" "}
                            <span className={lbMuted}>
                              {s.address}:{s.port}, weight {s.weight}
                              {s.backup ? ", backup" : ""}
                            </span>
                          </span>
                          {canOperate
                            ? (Object.keys(STATE_LABEL) as ("ready" | "drain" | "maint")[]).map((state) => (
                                <button
                                  key={state}
                                  type="button"
                                  aria-label={`${STATE_LABEL[state]} ${s.name} in ${b.name}`}
                                  disabled={busyKey !== null}
                                  onClick={() => void setState(b, s.name, state)}
                                  className="rounded-sm border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-800"
                                >
                                  {STATE_LABEL[state]}
                                </button>
                              ))
                            : null}
                        </li>
                      ))}
                    </ul>
                  </td>
                  {canChange ? (
                    <td className={lbTd}>
                      <div className="flex gap-2">
                        <button type="button" aria-label={`Edit backend ${b.name}`} className={lbIconBtn} onClick={() => setEditing(b)}>
                          <Pencil className="h-4 w-4" aria-hidden />
                        </button>
                        <button type="button" aria-label={`Delete backend ${b.name}`} className={lbIconBtn} onClick={() => void remove(b)}>
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing !== undefined ? (
        <BackendDialog
          clusterId={clusterId}
          existing={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setNotice("Backend saved. Review and apply to send it to the nodes.");
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
