"use client";

import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import type { LbDnsInput, LbDnsRecord, LbDnsResult } from "@lampstand/shared";
import { lbCall } from "./lb-client";
import { dnsResultText, replaceableProviders } from "./lb-logic";
import { lbBtnDanger, lbBtnSecondary, lbError, lbHint, lbIconBtn, lbMuted, lbOk, lbRow, lbTable, lbTableWrap, lbTd, lbTh } from "./lb-ui";

const PROVIDER_NAME = { cloudflare: "Public DNS (Cloudflare)", technitium: "Internal DNS (Technitium)" } as const;

/** Sends a DNS request for an endpoint. Both providers are unticked by default at the call sites. */
export function postDns(endpointId: string, input: LbDnsInput) {
  return lbCall<LbDnsResult>("POST", `endpoints/${endpointId}/dns`, input);
}

/** The two unticked provider boxes, shared by the create form and the DNS section. */
export function DnsProviderChecks({
  idBase,
  value,
  onChange,
  disabled,
}: {
  idBase: string;
  value: { cloudflare: boolean; technitium: boolean };
  onChange: (v: { cloudflare: boolean; technitium: boolean }) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">DNS records (optional)</legend>
      <label className="flex items-start gap-2 text-sm">
        <input
          id={`${idBase}-cf`}
          type="checkbox"
          className="mt-1"
          checked={value.cloudflare}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, cloudflare: e.target.checked })}
        />
        <span>
          Public record in Cloudflare, pointing at the cluster's public address
          <span className={`block ${lbMuted}`}>Needs the public address on the cluster and a Cloudflare token in the settings.</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          id={`${idBase}-tech`}
          type="checkbox"
          className="mt-1"
          checked={value.technitium}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, technitium: e.target.checked })}
        />
        <span>
          Internal record in Technitium, pointing at the virtual IP
          <span className={`block ${lbMuted}`}>Needs the cluster's virtual IP and the DNS settings.</span>
        </span>
      </label>
    </fieldset>
  );
}

/**
 * The results of a DNS request, one line per provider. A provider that already has a record of that name is shown with what
 * is there now; replacing it needs an explicit tick first, and only then is `replaceExisting` sent.
 */
export function DnsResultsView({ endpointId, results, onChanged }: { endpointId: string; results: LbDnsResult["results"]; onChanged: (next: LbDnsResult["results"]) => void }) {
  const [current, setCurrent] = useState(results);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const replaceable = replaceableProviders(current);

  async function replace() {
    setBusy(true);
    setError(null);
    const res = await postDns(endpointId, {
      cloudflare: replaceable.includes("cloudflare"),
      technitium: replaceable.includes("technitium"),
      replaceExisting: true,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setCurrent(res.data.results);
    setConfirmed(false);
    onChanged(res.data.results);
  }

  return (
    <div className="space-y-3" aria-live="polite">
      <ul className="space-y-2">
        {current.map((r) => (
          <li key={`${r.provider} ${r.name}`} className={r.status === "error" ? lbError : r.status === "exists" ? "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200" : lbOk}>
            <span className="font-medium">
              {PROVIDER_NAME[r.provider]}, {r.name}:
            </span> {dnsResultText(r)}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className={lbError}>
          {error}
        </p>
      ) : null}
      {replaceable.length > 0 ? (
        <div className="space-y-2 rounded-md border border-slate-300 p-3 dark:border-slate-700">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>I have checked the record shown above and want to replace it with one that points at this cluster.</span>
          </label>
          <button type="button" className={lbBtnDanger} disabled={!confirmed || busy} onClick={() => void replace()}>
            {busy ? "Replacing..." : "Replace the existing record"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Records Lampstand created for an endpoint: the list (with delete, only for records it made) and a way to add more. */
export function DnsRecordsSection({ endpointId, canChange }: { endpointId: string; canChange: boolean }) {
  const [records, setRecords] = useState<LbDnsRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState({ cloudflare: false, technitium: false });
  const [results, setResults] = useState<LbDnsResult["results"] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await lbCall<LbDnsRecord[]>("GET", `endpoints/${endpointId}/dns`);
    if (res.ok) {
      setRecords(res.data);
      setLoadError(null);
    } else {
      setLoadError(res.message);
    }
  }, [endpointId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setBusy(true);
    setError(null);
    setResults(null);
    const res = await postDns(endpointId, { ...checks, replaceExisting: false });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setResults(res.data.results);
    void load();
  }

  async function remove(r: LbDnsRecord) {
    if (!window.confirm(`Delete the ${r.provider === "cloudflare" ? "public" : "internal"} record ${r.name}? It was created by Lampstand.`)) return;
    setError(null);
    const res = await lbCall<{ id: string }>("DELETE", `dns-records/${r.id}`);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    void load();
  }

  return (
    <section aria-labelledby="lb-dns-title" className="space-y-3">
      <h3 id="lb-dns-title" className="text-sm font-semibold text-slate-800 dark:text-slate-200">
        DNS records for this endpoint
      </h3>
      {loadError ? (
        <p role="alert" className={lbError}>
          {loadError}
        </p>
      ) : null}
      {records === null && !loadError ? <p className={lbMuted}>Loading records...</p> : null}
      {records && records.length === 0 ? <p className={lbMuted}>No records made by Lampstand.</p> : null}
      {records && records.length > 0 ? (
        <div className={lbTableWrap} tabIndex={0} role="region" aria-label="DNS records, scrolls sideways on small screens">
          <table className={lbTable}>
            <caption className="sr-only">DNS records Lampstand created for this endpoint</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={lbTh}>
                  Provider
                </th>
                <th scope="col" className={lbTh}>
                  Name
                </th>
                <th scope="col" className={lbTh}>
                  Value
                </th>
                {canChange ? (
                  <th scope="col" className={lbTh}>
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {records.map((r) => (
                <tr key={r.id} className={lbRow}>
                  <td className={lbTd}>{r.provider === "cloudflare" ? "Cloudflare" : "Technitium"}</td>
                  <td className={lbTd}>
                    {r.name} <span className={lbMuted}>{r.type}</span>
                  </td>
                  <td className={lbTd}>{r.value}</td>
                  {canChange ? (
                    <td className={lbTd}>
                      <button type="button" aria-label={`Delete the record ${r.name}`} className={lbIconBtn} onClick={() => void remove(r)}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {canChange ? (
        <div className="space-y-3">
          <DnsProviderChecks idBase={`lb-dns-${endpointId}`} value={checks} onChange={setChecks} disabled={busy} />
          <p className={lbHint}>Both are off unless ticked. An existing record of the same name is shown and left alone.</p>
          {error ? (
            <p role="alert" className={lbError}>
              {error}
            </p>
          ) : null}
          <button type="button" className={lbBtnSecondary} disabled={busy || (!checks.cloudflare && !checks.technitium)} onClick={() => void create()}>
            {busy ? "Creating..." : "Create the ticked records"}
          </button>
          {results ? <DnsResultsView key={JSON.stringify(results)} endpointId={endpointId} results={results} onChanged={() => void load()} /> : null}
        </div>
      ) : null}
    </section>
  );
}
