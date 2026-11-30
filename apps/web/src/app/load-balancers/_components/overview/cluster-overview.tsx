"use client";

import { useCallback, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { PERMISSIONS, type LbCluster, type LbNode } from "@lampstand/shared";
import { can, sendJson, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { loadJson, readProblem, type Loaded } from "./api";
import { ClusterFormModal } from "./cluster-form";
import { NodeFormModal } from "./node-form";
import { NodeCard } from "./node-card";
import { ConfirmModal } from "./confirm";
import { ClusterDifferences } from "./differences";

type NodeDialog = { mode: "add" } | { mode: "edit"; node: LbNode };

/** The cluster's own details, its nodes with their checks and status, and how the nodes differ. */
export function ClusterOverview({ clusterId }: { clusterId: string }) {
  const me = useViewer();
  const canAdmin = can(me, PERMISSIONS.LOADBALANCERS_ADMIN);
  const [res, setRes] = useState<Loaded<LbCluster> | null>(null);
  const [editing, setEditing] = useState(false);
  const [nodeDialog, setNodeDialog] = useState<NodeDialog | null>(null);
  const [deleting, setDeleting] = useState<LbNode | null>(null);

  const load = useCallback(async () => setRes(await loadJson<LbCluster>(`/api/load-balancers/clusters/${clusterId}`)), [clusterId]);
  usePoll(load, 30_000);

  if (res === null) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;
  if (res.kind === "error") {
    return (
      <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
        The cluster could not be read: {readProblem(res)}
      </p>
    );
  }
  const cluster = res.data;

  return (
    <div className="space-y-6">
      <section aria-labelledby="lb-details" className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="lb-details" className="text-base font-semibold">
            Details
          </h2>
          {canAdmin ? (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Pencil aria-hidden className="h-4 w-4" /> Edit details
            </button>
          ) : null}
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-slate-600 dark:text-slate-300">Virtual IP</dt>
          <dd className="font-mono text-xs">{cluster.virtualIp || "Not set"}</dd>
          <dt className="text-slate-600 dark:text-slate-300">Public address</dt>
          <dd className="font-mono text-xs">{cluster.publicAddress || "Not set"}</dd>
          <dt className="text-slate-600 dark:text-slate-300">Notes</dt>
          <dd className="whitespace-pre-line">{cluster.notes || "None"}</dd>
        </dl>
      </section>

      <section aria-labelledby="lb-nodes" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="lb-nodes" className="text-base font-semibold">
            Nodes
          </h2>
          {canAdmin ? (
            <button type="button" onClick={() => setNodeDialog({ mode: "add" })} className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">
              <Plus aria-hidden className="h-4 w-4" /> Add a node
            </button>
          ) : null}
        </div>
        {cluster.nodes.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            No nodes yet. Each node needs the setup in the guide before it can be added.
          </p>
        ) : (
          cluster.nodes.map((n) => (
            <NodeCard
              key={n.id}
              node={n}
              canAdmin={canAdmin}
              onChanged={load}
              onEdit={(node) => setNodeDialog({ mode: "edit", node })}
              onDelete={setDeleting}
            />
          ))
        )}
      </section>

      <ClusterDifferences cluster={cluster} />

      {editing ? (
        <ClusterFormModal
          initial={cluster}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      ) : null}
      {nodeDialog ? (
        <NodeFormModal
          cluster={cluster}
          initial={nodeDialog.mode === "edit" ? nodeDialog.node : null}
          onClose={() => setNodeDialog(null)}
          onSaved={() => {
            setNodeDialog(null);
            void load();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmModal
          title={`Delete ${deleting.name}?`}
          message="The node is removed from Lampstand. HAProxy on the server itself is not changed."
          confirmLabel="Delete node"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await sendJson(`/api/load-balancers/nodes/${deleting.id}`, "DELETE");
            setDeleting(null);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}
