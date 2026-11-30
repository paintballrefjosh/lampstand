"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Pencil, RefreshCw, Trash2 } from "lucide-react";
import type { LbNode, LbNodeCheck } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { CheckChip, GUIDE_HREF, checkKeyLabel } from "./check-ui";
import { NodeConfigPanel, NodeStatusPanel } from "./node-status";
import { when } from "./api";

const btn = "inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800";

/** One node: its pinned details, the last check, live status and (on request) its configuration. */
export function NodeCard({
  node,
  canAdmin,
  onChanged,
  onEdit,
  onDelete,
}: {
  node: LbNode;
  canAdmin: boolean;
  onChanged: () => void;
  onEdit: (n: LbNode) => void;
  onDelete: (n: LbNode) => void;
}) {
  const headId = useId();
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const last: LbNodeCheck | null = node.lastCheck;
  const needsHelp = !!last && last.status !== "ok";

  async function check() {
    setChecking(true);
    setCheckErr(null);
    try {
      await sendJson(`/api/load-balancers/nodes/${node.id}/check`, "POST");
      onChanged();
    } catch (x) {
      setCheckErr((x as Error).message);
    } finally {
      setChecking(false);
    }
  }

  return (
    <article aria-labelledby={headId} className="rounded-md border border-slate-300 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={headId} className="text-base font-semibold">
            {node.name}
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300">Apply order {node.position}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {last ? <CheckChip status={last.status} /> : <span className="text-xs text-slate-600 dark:text-slate-300">Not checked yet</span>}
          {canAdmin ? (
            <>
              <button type="button" onClick={check} disabled={checking} className={btn}>
                <RefreshCw aria-hidden className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} />
                {checking ? "Checking…" : "Check now"}
              </button>
              <button type="button" onClick={() => onEdit(node)} className={btn} aria-label={`Edit ${node.name}`}>
                <Pencil aria-hidden className="h-4 w-4" /> Edit
              </button>
              <button type="button" onClick={() => onDelete(node)} className={btn} aria-label={`Delete ${node.name}`}>
                <Trash2 aria-hidden className="h-4 w-4" /> Delete
              </button>
            </>
          ) : null}
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600 dark:text-slate-300">Address</dt>
        <dd className="break-all font-mono text-xs">{node.apiUrl}</dd>
        <dt className="text-slate-600 dark:text-slate-300">API user</dt>
        <dd className="font-mono text-xs">{node.username}</dd>
        <dt className="text-slate-600 dark:text-slate-300">Pinned certificate</dt>
        <dd className="break-all font-mono text-xs">{node.tlsFingerprint}</dd>
        <dt className="text-slate-600 dark:text-slate-300">HAProxy</dt>
        <dd className="text-xs">{last?.haproxyVersion ?? "unknown"}</dd>
        <dt className="text-slate-600 dark:text-slate-300">Data Plane API</dt>
        <dd className="text-xs">{last?.apiVersion ?? "unknown"}</dd>
        <dt className="text-slate-600 dark:text-slate-300">Last check</dt>
        <dd className="text-xs">{last ? when(last.checkedAt) : "never"}</dd>
      </dl>

      {checkErr ? (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
          The check could not run: {checkErr}
        </p>
      ) : null}

      {last ? (
        <div className="mt-3">
          <h4 className="text-sm font-medium">Check results</h4>
          <ul className="mt-1 space-y-1.5">
            {last.results.map((r) => (
              <li key={r.key} className="flex flex-wrap items-start gap-2 text-sm">
                <CheckChip status={r.status} />
                <span>
                  <span className="font-medium">{checkKeyLabel(r.key)}:</span> {r.message}
                </span>
              </li>
            ))}
          </ul>
          {needsHelp ? (
            <p className="mt-2 text-sm">
              Something needs attention.{" "}
              <Link href={GUIDE_HREF} className="text-brand-600 underline dark:text-brand-400">
                Read the setup guide
              </Link>{" "}
              for what each node needs.
            </p>
          ) : null}
        </div>
      ) : null}

      <details open className="mt-4 rounded-md border border-slate-200 p-3 dark:border-slate-800">
        <summary className="cursor-pointer text-sm font-medium">Live status</summary>
        <div className="mt-3">
          <NodeStatusPanel nodeId={node.id} />
        </div>
      </details>

      <details className="mt-3 rounded-md border border-slate-200 p-3 dark:border-slate-800">
        <summary className="cursor-pointer text-sm font-medium">Configuration</summary>
        <div className="mt-3">
          <NodeConfigPanel nodeId={node.id} />
        </div>
      </details>
    </article>
  );
}
