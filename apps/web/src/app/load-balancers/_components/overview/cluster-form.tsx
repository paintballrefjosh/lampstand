"use client";

import { useId, useState, type FormEvent } from "react";
import type { LbCluster, LbClusterInput } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal, inputCls } from "@/app/monitoring/network-cisco/cisco-ui";

/** Add or edit a cluster's details. The nodes are added on the cluster page, not here. */
export function ClusterFormModal({ initial, onClose, onSaved }: { initial: LbCluster | null; onClose: () => void; onSaved: (c: LbCluster) => void }) {
  const ids = { name: useId(), vip: useId(), pub: useId(), notes: useId() };
  const [name, setName] = useState(initial?.name ?? "");
  const [virtualIp, setVirtualIp] = useState(initial?.virtualIp ?? "");
  const [publicAddress, setPublicAddress] = useState(initial?.publicAddress ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    const body: LbClusterInput = {
      name: name.trim(),
      virtualIp: virtualIp.trim(),
      publicAddress: publicAddress.trim(),
      notes,
    };
    try {
      const saved = initial
        ? await sendJson<LbCluster>(`/api/load-balancers/clusters/${initial.id}`, "PATCH", body)
        : await sendJson<LbCluster>("/api/load-balancers/clusters", "POST", body);
      onSaved(saved);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={initial ? `Edit ${initial.name}` : "Add a cluster"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <div>
          <label htmlFor={ids.name} className="text-xs text-slate-600 dark:text-slate-300">Name</label>
          <input id={ids.name} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Main site" className={`${inputCls} w-full`} />
        </div>
        <div>
          <label htmlFor={ids.vip} className="text-xs text-slate-600 dark:text-slate-300">Virtual IP (the address clients use, moved by keepalived)</label>
          <input id={ids.vip} maxLength={255} value={virtualIp} onChange={(e) => setVirtualIp(e.target.value)} placeholder="10.0.0.10" className={`${inputCls} w-full font-mono`} />
        </div>
        <div>
          <label htmlFor={ids.pub} className="text-xs text-slate-600 dark:text-slate-300">Public address or host name (optional)</label>
          <input id={ids.pub} maxLength={255} value={publicAddress} onChange={(e) => setPublicAddress(e.target.value)} placeholder="203.0.113.10" className={`${inputCls} w-full font-mono`} />
        </div>
        <div>
          <label htmlFor={ids.notes} className="text-xs text-slate-600 dark:text-slate-300">Notes</label>
          <textarea id={ids.notes} rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} className={`${inputCls} w-full`} />
        </div>
        {err ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{err}</p> : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
