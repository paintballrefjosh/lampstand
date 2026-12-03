"use client";

import { useCallback, useState } from "react";
import { RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import {
  LB_HTTP01_WARNING,
  lbCertificateInputSchema,
  type LbCertMethod,
  type LbCertificate,
  type LbCluster,
} from "@lampstand/shared";
import { DialogFrame } from "@/components/modal";
import { usePoll } from "@/lib/use-poll";
import { lbCall } from "../routing/lb-client";
import { certExpiryText, certsBusy, daysUntil, parseNames, wildcardWithHttp } from "../routing/lb-logic";
import {
  lbBtnPrimary,
  lbBtnSecondary,
  lbDialog,
  lbError,
  lbHint,
  lbIconBtn,
  lbInput,
  lbMuted,
  lbOk,
  lbTable,
  lbTableWrap,
  lbTd,
  lbTh,
  lbWarn,
} from "../routing/lb-ui";

const STATUS_TEXT: Record<LbCertificate["status"], string> = {
  pending: "Waiting to be issued",
  issuing: "Issuing",
  issued: "Issued",
  failed: "Failed",
};

const METHOD_TEXT: Record<LbCertMethod, string> = {
  "http-01": "HTTP validation",
  "dns-01": "DNS validation (Cloudflare)",
};

export function CertificatesClient({ clusterId, canChange }: { clusterId: string; canChange: boolean }) {
  const [certs, setCerts] = useState<LbCertificate[]>([]);
  const [nodeNames, setNodeNames] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  const load = useCallback(async () => {
    const [c, cl] = await Promise.all([
      lbCall<LbCertificate[]>("GET", `clusters/${clusterId}/certificates`),
      lbCall<LbCluster>("GET", `clusters/${clusterId}`),
    ]);
    setLoaded(true);
    if (!c.ok) {
      setLoadError(c.message);
      return;
    }
    setLoadError(null);
    setCerts(c.data);
    if (cl.ok) setNodeNames(Object.fromEntries(cl.data.nodes.map((n) => [n.id, n.name])));
  }, [clusterId]);

  usePoll(load, 30_000);
  // While a certificate is being issued, check every few seconds so the state shows without a reload.
  usePoll(load, 4_000, { enabled: certsBusy(certs), immediate: false });

  async function renew(c: LbCertificate) {
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    const res = await lbCall<LbCertificate>("POST", `certificates/${c.id}/renew`);
    setBusyId(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(`Renewal started for ${c.names.join(", ")}.`);
    void load();
  }

  async function recheck(c: LbCertificate) {
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    const res = await lbCall<LbCertificate>("POST", `certificates/${c.id}/recheck`);
    setBusyId(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(`Checked the nodes for ${c.names.join(", ")}. Plan again to see the HTTPS routes it allows.`);
    void load();
  }

  async function remove(c: LbCertificate) {
    if (!window.confirm(`Delete the certificate for ${c.names.join(", ")}? Its private key is removed from every node it was copied to.`)) return;
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    const res = await lbCall<{ id: string }>("DELETE", `certificates/${c.id}`);
    setBusyId(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(`Deleted the certificate for ${c.names.join(", ")}.`);
    void load();
  }

  const now = new Date();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Certificates</h2>
          <p className={lbMuted}>
            Each certificate is issued once, copied to every node and renewed automatically when a third of its life is left.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={lbBtnSecondary} onClick={() => void load()} aria-label="Refresh certificates">
            <RefreshCw className="mr-1 inline h-4 w-4" aria-hidden /> Refresh
          </button>
          {canChange ? (
            <button type="button" className={lbBtnPrimary} onClick={() => setRequesting(true)}>
              Request a certificate
            </button>
          ) : null}
        </div>
      </div>

      {loadError ? (
        <p role="alert" className={lbError}>
          {loadError}
        </p>
      ) : null}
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

      {loaded && certs.length === 0 && !loadError ? (
        <p className="rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No certificates yet.{canChange ? " Request one for a name an endpoint will serve over HTTPS." : ""}
        </p>
      ) : null}

      {certs.length > 0 ? (
        <div className={lbTableWrap} tabIndex={0} role="region" aria-label="Certificates, scrolls sideways on small screens">
          <table className={lbTable}>
            <caption className="sr-only">Certificates of this cluster</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={lbTh}>
                  Names
                </th>
                <th scope="col" className={lbTh}>
                  Method
                </th>
                <th scope="col" className={lbTh}>
                  Status
                </th>
                <th scope="col" className={lbTh}>
                  Expires
                </th>
                <th scope="col" className={lbTh}>
                  On each node
                </th>
                {canChange ? (
                  <th scope="col" className={lbTh}>
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {certs.map((c) => {
                const days = daysUntil(c.notAfter, now);
                const soon = days !== null && days < 14;
                return (
                  <tr key={c.id}>
                    <td className={lbTd}>{c.names.join(", ")}</td>
                    <td className={lbTd}>{METHOD_TEXT[c.method]}</td>
                    <td className={lbTd}>
                      <span className={c.status === "failed" ? "text-rose-700 dark:text-rose-300" : undefined}>{STATUS_TEXT[c.status]}</span>
                      {c.lastError ? <div className="text-xs text-rose-700 dark:text-rose-300">{c.lastError}</div> : null}
                      {c.nextAttemptAt && c.status === "failed" ? (
                        <div className={lbMuted}>Next try {new Date(c.nextAttemptAt).toLocaleString()}</div>
                      ) : null}
                    </td>
                    <td className={lbTd}>
                      <span className={soon ? "font-medium text-amber-800 dark:text-amber-300" : undefined}>{certExpiryText(c, now)}</span>
                    </td>
                    <td className={lbTd}>
                      <ul className="space-y-1">
                        {c.nodes.length === 0 ? <li className={lbMuted}>Not copied yet</li> : null}
                        {c.nodes.map((n) => (
                          <li key={n.nodeId}>
                            <span className="font-medium">{nodeNames[n.nodeId] ?? "Node"}</span>:{" "}
                            {n.deployed ? "has it" : "missing"}, {n.serving === null ? "serving not checked" : n.serving ? "serving it" : "not serving it"}
                            {n.error ? <div className="text-xs text-rose-700 dark:text-rose-300">{n.error}</div> : null}
                          </li>
                        ))}
                      </ul>
                    </td>
                    {canChange ? (
                      <td className={lbTd}>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            aria-label={`Renew the certificate for ${c.names.join(", ")}`}
                            title="Renew: ask the authority for a new certificate and copy it to every node"
                            className={lbIconBtn}
                            disabled={busyId !== null || c.status === "issuing"}
                            onClick={() => void renew(c)}
                          >
                            <RefreshCw className="h-4 w-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            aria-label={`Re-check the nodes for the certificate for ${c.names.join(", ")}`}
                            title="Re-check: see what each node serves and copy the certificate where it is missing, without asking the authority"
                            className={lbIconBtn}
                            disabled={busyId !== null || c.status === "issuing" || c.notAfter === null}
                            onClick={() => void recheck(c)}
                          >
                            <ShieldCheck className="h-4 w-4" aria-hidden />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete the certificate for ${c.names.join(", ")}`}
                            title="Delete: remove the certificate and its key from every node"
                            className={lbIconBtn}
                            disabled={busyId !== null}
                            onClick={() => void remove(c)}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {requesting ? (
        <RequestDialog
          clusterId={clusterId}
          onClose={() => setRequesting(false)}
          onRequested={() => {
            setRequesting(false);
            setNotice("Certificate requested. It appears here as it is issued.");
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function RequestDialog({ clusterId, onClose, onRequested }: { clusterId: string; onClose: () => void; onRequested: () => void }) {
  const [namesText, setNamesText] = useState("");
  const [method, setMethod] = useState<LbCertMethod>("http-01");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const names = parseNames(namesText);
  const blocked = wildcardWithHttp(names, method);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    if (blocked) {
      setError("A wildcard name needs DNS validation. Choose DNS validation, or remove the wildcard.");
      return;
    }
    const parsed = lbCertificateInputSchema.safeParse({ names, method });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the names.");
      return;
    }
    setBusy(true);
    const res = await lbCall<LbCertificate>("POST", `clusters/${clusterId}/certificates`, parsed.data);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onRequested();
  }

  return (
    <DialogFrame onClose={onClose} label="Request a certificate" overlayClassName="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" className={lbDialog}>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Request a certificate</h2>
        {error ? (
          <p role="alert" className={lbError}>
            {error}
          </p>
        ) : null}

        <div>
          <label htmlFor="lb-cert-names" className="block text-sm font-medium text-slate-800 dark:text-slate-200">
            Names
          </label>
          <textarea
            id="lb-cert-names"
            rows={3}
            className={lbInput}
            value={namesText}
            placeholder={"app.example.org\nwiki.example.org"}
            aria-describedby="lb-cert-names-hint"
            onChange={(e) => setNamesText(e.target.value)}
          />
          <p id="lb-cert-names-hint" className={lbHint}>
            One or more host names, separated by spaces, commas or new lines. Up to 20.
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">How to prove the names are yours</legend>
          {(Object.keys(METHOD_TEXT) as LbCertMethod[]).map((m) => (
            <label key={m} className="flex items-start gap-2 text-sm">
              <input type="radio" name="lb-cert-method" value={m} className="mt-1" checked={method === m} onChange={() => setMethod(m)} />
              <span>{METHOD_TEXT[m]}</span>
            </label>
          ))}
        </fieldset>

        {method === "http-01" ? (
          <p role="note" className={lbWarn}>
            {LB_HTTP01_WARNING}
          </p>
        ) : null}
        {blocked ? (
          <p role="alert" className={lbError}>
            A wildcard name needs DNS validation. HTTP validation cannot issue it.
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button type="button" className={lbBtnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={lbBtnPrimary} disabled={busy || blocked || names.length === 0}>
            {busy ? "Requesting..." : "Request certificate"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
