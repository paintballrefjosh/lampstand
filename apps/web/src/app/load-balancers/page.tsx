"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { BookOpen, Pencil, Plus, Settings as SettingsIcon, Split, Trash2 } from "lucide-react";
import { PERMISSIONS, type LbCluster, type LbNode } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, sendJson, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { CheckChip } from "./_components/overview/check-ui";
import { ClusterFormModal } from "./_components/overview/cluster-form";
import { ConfirmModal } from "./_components/overview/confirm";
import { loadJson, readProblem, type Loaded } from "./_components/overview/api";

const btn = "inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800";

/** The worst status across a cluster's nodes, or null when none has been checked. */
function worst(nodes: LbNode[]): LbNode["lastCheck"] {
  const order = { fail: 2, warn: 1, ok: 0 } as const;
  let out: LbNode["lastCheck"] = null;
  for (const n of nodes) {
    if (!n.lastCheck) continue;
    if (!out || order[n.lastCheck.status] > order[out.status]) out = n.lastCheck;
  }
  return out;
}

/** Every cluster of HAProxy nodes, with the links to the guide and the settings. Adding, editing and deleting is for admins. */
export default function LoadBalancersPage() {
  const me = useViewer();
  const canAdmin = can(me, PERMISSIONS.LOADBALANCERS_ADMIN);
  const [res, setRes] = useState<Loaded<LbCluster[]> | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<LbCluster | null>(null);
  const [deleting, setDeleting] = useState<LbCluster | null>(null);

  const load = useCallback(async () => setRes(await loadJson<LbCluster[]>("/api/load-balancers/clusters")), []);
  usePoll(load, 30_000);

  const clusters = res?.kind === "ok" ? res.data : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={Split}>Load balancers</PageTitle>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">HAProxy clusters: the nodes, their checks and configuration.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/load-balancers/guide" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
            <BookOpen aria-hidden className="h-4 w-4" /> Setup guide
          </Link>
          {canAdmin ? (
            <Link href="/load-balancers/settings" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
              <SettingsIcon aria-hidden className="h-4 w-4" /> Settings
            </Link>
          ) : null}
          {canAdmin ? (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">
              <Plus aria-hidden className="h-4 w-4" /> Add a cluster
            </button>
          ) : null}
        </div>
      </div>

      {res === null ? <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p> : null}
      {res?.kind === "error" ? (
        <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
          The clusters could not be read: {readProblem(res)}
        </p>
      ) : null}

      {clusters && clusters.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          No clusters yet.{canAdmin ? " Add one, then add its nodes. The setup guide says what each node needs first." : ""}
        </p>
      ) : null}

      {clusters && clusters.length > 0 ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {clusters.map((c) => {
            const w = worst(c.nodes);
            return (
              <li key={c.id} className="rounded-md border border-slate-300 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <Link href={`/load-balancers/${c.id}`} className="text-base font-semibold text-brand-700 hover:underline dark:text-brand-300">
                    {c.name}
                  </Link>
                  {w ? <CheckChip status={w.status} /> : null}
                </div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-600 dark:text-slate-300">Virtual IP</dt>
                  <dd className="font-mono text-xs">{c.virtualIp || "Not set"}</dd>
                  <dt className="text-slate-600 dark:text-slate-300">Nodes</dt>
                  <dd>{c.nodes.length === 0 ? "None yet" : c.nodes.map((n) => n.name).join(", ")}</dd>
                </dl>
                {canAdmin ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setEditing(c)} className={btn} aria-label={`Edit ${c.name}`}>
                      <Pencil aria-hidden className="h-4 w-4" /> Edit
                    </button>
                    <button type="button" onClick={() => setDeleting(c)} className={btn} aria-label={`Delete ${c.name}`}>
                      <Trash2 aria-hidden className="h-4 w-4" /> Delete
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {adding ? (
        <ClusterFormModal
          initial={null}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}
      {editing ? (
        <ClusterFormModal
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmModal
          title={`Delete ${deleting.name}?`}
          message={`Its ${deleting.nodes.length} node${deleting.nodes.length === 1 ? "" : "s"} go too. HAProxy on the servers itself is not changed.`}
          confirmLabel="Delete cluster"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await sendJson(`/api/load-balancers/clusters/${deleting.id}`, "DELETE");
            setDeleting(null);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}
