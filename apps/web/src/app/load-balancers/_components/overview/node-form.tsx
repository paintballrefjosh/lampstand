"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import type { LbCertificateInfo, LbCluster, LbNode, LbProbeInput } from "@lampstand/shared";
import { LB_DEFAULT_API_PORT, lbApiUrlSchema } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal, inputCls } from "@/app/monitoring/network-cisco/cisco-ui";
import { GUIDE_HREF } from "./check-ui";
import { when } from "./api";

/**
 * Add a node to a cluster, or edit one. The address is the node's own, never the virtual IP. "Fetch certificate" reads the
 * certificate the node shows; the person ticks that it is the node's before the fingerprint is pinned. The password is
 * never returned: an empty field keeps the stored one, and a changed address, user name or certificate asks for it again.
 */
export function NodeFormModal({
  cluster,
  initial,
  onClose,
  onSaved,
}: {
  cluster: LbCluster;
  initial: LbNode | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ids = { name: useId(), url: useId(), user: useId(), pass: useId(), pos: useId(), confirm: useId() };
  const [name, setName] = useState(initial?.name ?? "");
  const [apiUrl, setApiUrl] = useState(initial?.apiUrl ?? `https://10.0.0.11:${LB_DEFAULT_API_PORT}`);
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState("");
  const [position, setPosition] = useState(initial?.position ?? cluster.nodes.length);
  const [probe, setProbe] = useState<LbCertificateInfo | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeErr, setProbeErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** The fingerprint that will be pinned: the newly confirmed one, or (when editing) the stored one. */
  // An address that changed needs its certificate fetched again: the pinned one belongs to the old address.
  const addressChanged = !!initial && apiUrl.trim() !== initial.apiUrl;
  const fingerprintReady = probe ? confirmed : !!initial && !addressChanged;
  const certificateChanged = !!initial && !!probe && confirmed && probe.fingerprint !== initial.tlsFingerprint;
  const needsPassword = !!initial && (certificateChanged || apiUrl.trim() !== initial.apiUrl || username.trim() !== initial.username);

  function changeUrl(v: string) {
    setApiUrl(v);
    setProbe(null);
    setConfirmed(false);
    setProbeErr(null);
  }

  async function fetchCertificate() {
    setProbing(true);
    setProbeErr(null);
    setProbe(null);
    setConfirmed(false);
    try {
      const body: LbProbeInput = { apiUrl: apiUrl.trim() };
      setProbe(await sendJson<LbCertificateInfo>("/api/load-balancers/probe-certificate", "POST", body));
    } catch (x) {
      setProbeErr((x as Error).message);
    } finally {
      setProbing(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!fingerprintReady) return setErr("Fetch the certificate and tick that it is the node's before saving.");
    if (!initial && !password) return setErr("Enter the password the node's Data Plane API user has.");
    if (needsPassword && !password) return setErr("The address, user name or certificate changed: enter the password again.");
    const addressCheck = lbApiUrlSchema.safeParse(apiUrl.trim());
    if (!addressCheck.success) return setErr(addressCheck.error.issues[0]?.message ?? "Check the address.");
    setBusy(true);
    try {
      const common = {
        name: name.trim(),
        apiUrl: apiUrl.trim(),
        username: username.trim(),
        position,
        ...(password ? { password } : {}),
      };
      if (initial) {
        const body = probe && confirmed && probe.fingerprint !== initial.tlsFingerprint ? { ...common, tlsFingerprint: probe.fingerprint } : common;
        await sendJson(`/api/load-balancers/nodes/${initial.id}`, "PATCH", body);
      } else {
        await sendJson(`/api/load-balancers/clusters/${cluster.id}/nodes`, "POST", { ...common, password, tlsFingerprint: probe?.fingerprint ?? "" });
      }
      onSaved();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={initial ? `Edit ${initial.name}` : `Add a node to ${cluster.name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm">
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Use the node's own address, not the virtual IP. Before the first save, the node's setup must be done:{" "}
          <Link href={GUIDE_HREF} className="text-brand-600 underline dark:text-brand-400">
            read the guide
          </Link>
          .
        </p>
        <div>
          <label htmlFor={ids.name} className="text-xs text-slate-600 dark:text-slate-300">Name</label>
          <input id={ids.name} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="lb1" className={`${inputCls} w-full`} />
        </div>
        <div>
          <label htmlFor={ids.url} className="text-xs text-slate-600 dark:text-slate-300">Data Plane API address</label>
          <input
            id={ids.url}
            required
            type="url"
            maxLength={300}
            value={apiUrl}
            onChange={(e) => changeUrl(e.target.value)}
            placeholder={`https://10.0.0.11:${LB_DEFAULT_API_PORT}`}
            className={`${inputCls} w-full font-mono`}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.user} className="text-xs text-slate-600 dark:text-slate-300">Data Plane API user</label>
            <input id={ids.user} required maxLength={128} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className={`${inputCls} w-full`} />
          </div>
          <div>
            <label htmlFor={ids.pass} className="text-xs text-slate-600 dark:text-slate-300">Password</label>
            <input
              id={ids.pass}
              type="password"
              maxLength={256}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder={initial ? "[saved]" : ""}
              aria-describedby={`${ids.pass}-hint`}
              className={`${inputCls} w-full`}
            />
            <p id={`${ids.pass}-hint`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {initial ? "Leave empty to keep the saved password. It is never shown again." : "Stored encrypted, never shown again."}
            </p>
          </div>
        </div>
        <div>
          <label htmlFor={ids.pos} className="text-xs text-slate-600 dark:text-slate-300">Apply order (lowest first; the usual standby gets the lowest)</label>
          <input id={ids.pos} type="number" min={0} max={100} step={1} value={position} onChange={(e) => setPosition(Number(e.target.value))} className={`${inputCls} w-24`} />
        </div>

        <div className="rounded-md border border-slate-300 p-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Certificate</p>
            <button
              type="button"
              onClick={fetchCertificate}
              disabled={probing || !apiUrl.trim()}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {probing ? "Fetching…" : "Fetch certificate"}
            </button>
          </div>
          {!probe && !probeErr && initial ? (
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              Pinned: <span className="font-mono break-all">{initial.tlsFingerprint}</span>. Fetch again only if the node's certificate changed.
            </p>
          ) : null}
          {!probe && !probeErr && !initial ? (
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">Fetch the certificate the node shows, then confirm it before saving.</p>
          ) : null}
          {probeErr ? (
            <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
              The certificate could not be read: {probeErr}
            </p>
          ) : null}
          {probe ? (
            <div className="mt-2 space-y-2">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-slate-600 dark:text-slate-300">Subject</dt>
                <dd className="break-all">{probe.subject}</dd>
                <dt className="text-slate-600 dark:text-slate-300">Issuer</dt>
                <dd className="break-all">{probe.issuer}</dd>
                <dt className="text-slate-600 dark:text-slate-300">Expires</dt>
                <dd>{when(probe.validTo)}</dd>
                <dt className="text-slate-600 dark:text-slate-300">SHA-256</dt>
                <dd className="break-all font-mono">{probe.fingerprint}</dd>
              </dl>
              <label htmlFor={ids.confirm} className="flex items-start gap-2 text-sm">
                <input id={ids.confirm} type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
                <span>I have checked this fingerprint against the node's own certificate, and it is the node's.</span>
              </label>
            </div>
          ) : null}
        </div>

        {err ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {err}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy ? "Saving…" : "Save node"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
