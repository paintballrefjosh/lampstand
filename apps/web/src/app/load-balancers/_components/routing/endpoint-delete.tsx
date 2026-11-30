"use client";

import { useEffect, useId, useState } from "react";
import type { LbDnsRecord, LbEndpoint } from "@lampstand/shared";
import { DialogFrame } from "@/components/modal";
import { lbCall } from "./lb-client";
import { lbBtnDanger, lbBtnSecondary, lbDialog, lbError, lbMuted } from "./lb-ui";

/**
 * Confirms the delete of an endpoint. When Lampstand made DNS records for it, a tick box offers to remove them too; only
 * those records are removed (the API refuses to touch any other). The tick box is off by default.
 */
export function EndpointDeleteDialog({
  endpoint,
  onClose,
  onDeleted,
}: {
  endpoint: LbEndpoint;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  const titleId = useId();
  const boxId = useId();
  const label = `${endpoint.domain}${endpoint.pathPrefix}`;
  const [records, setRecords] = useState<LbDnsRecord[] | null>(null);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [removeDns, setRemoveDns] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void lbCall<LbDnsRecord[]>("GET", `endpoints/${endpoint.id}/dns`).then((res) => {
      if (!live) return;
      if (res.ok) setRecords(res.data);
      else setRecordsError(res.message);
    });
    return () => {
      live = false;
    };
  }, [endpoint.id]);

  const hasRecords = records !== null && records.length > 0;

  async function confirm() {
    setBusy(true);
    setError(null);
    const path = `endpoints/${endpoint.id}${removeDns && hasRecords ? "?removeDns=true" : ""}`;
    const res = await lbCall<{ id: string }>("DELETE", path);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onDeleted(
      removeDns && hasRecords
        ? `Deleted ${label} and its DNS records. Review and apply to remove it from the nodes.`
        : `Deleted ${label}. Review and apply to remove it from the nodes.`,
    );
  }

  return (
    <DialogFrame onClose={onClose} labelledBy={titleId} overlayClassName="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" className={lbDialog}>
      <div className="space-y-4">
        <h2 id={titleId} className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Delete {label}?
        </h2>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          The endpoint is removed from Lampstand now, and from the nodes at the next apply.
        </p>

        {records === null && !recordsError ? <p className={lbMuted}>Checking for DNS records...</p> : null}
        {recordsError ? (
          <p role="alert" className={lbError}>
            The DNS records could not be read: {recordsError}
          </p>
        ) : null}
        {hasRecords ? (
          <div className="space-y-2 rounded-md border border-slate-300 p-3 dark:border-slate-700">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">Lampstand made these DNS records for it:</p>
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700 dark:text-slate-300">
              {records.map((r) => (
                <li key={r.id}>
                  {r.provider === "cloudflare" ? "Public" : "Internal"} {r.type} {r.name} ({r.value})
                </li>
              ))}
            </ul>
            <label htmlFor={boxId} className="flex items-start gap-2 text-sm">
              <input id={boxId} type="checkbox" className="mt-1" checked={removeDns} disabled={busy} onChange={(e) => setRemoveDns(e.target.checked)} />
              <span>Also remove the DNS records Lampstand created</span>
            </label>
            {!removeDns ? <p className={lbMuted}>The records stay in place if this is left unticked.</p> : null}
          </div>
        ) : null}

        {error ? (
          <p role="alert" className={lbError}>
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button type="button" className={lbBtnSecondary} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={lbBtnDanger} onClick={() => void confirm()} disabled={busy || (records === null && !recordsError)}>
            {busy ? "Deleting..." : "Delete endpoint"}
          </button>
        </div>
      </div>
    </DialogFrame>
  );
}
