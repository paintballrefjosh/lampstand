"use client";

import { useState } from "react";
import { lbEndpointInputSchema, type LbBackend, type LbCertificate, type LbDnsResult, type LbEndpoint } from "@lampstand/shared";
import { DialogFrame } from "@/components/modal";
import { lbCall } from "./lb-client";
import { certCovers, parseNames } from "./lb-logic";
import { DnsProviderChecks, DnsRecordsSection, DnsResultsView, postDns } from "./dns-records";
import { lbBtnPrimary, lbBtnSecondary, lbDialog, lbError, lbHint, lbInput, lbLabel, lbOk, lbWarn } from "./lb-ui";

interface EndpointDraft {
  /** Every name, as typed: the first is the endpoint's domain, the rest its aliases. */
  names: string;
  pathPrefix: string;
  backendId: string;
  https: boolean;
  redirectHttp: boolean;
  certificateId: string;
}

function draftFrom(e: LbEndpoint | null): EndpointDraft {
  if (e) {
    return {
      names: [e.domain, ...e.aliases].join(", "),
      pathPrefix: e.pathPrefix,
      backendId: e.backendId,
      https: e.https,
      redirectHttp: e.redirectHttp,
      certificateId: e.certificateId ?? "",
    };
  }
  return { names: "", pathPrefix: "", backendId: "", https: false, redirectHttp: false, certificateId: "" };
}

/**
 * Add or edit an endpoint: a domain (and optional path) sent to a backend, with HTTPS and a certificate. When it is created,
 * the two DNS boxes (both unticked) create records after the save; the results stay on screen with any replacement needing a
 * tick. An existing endpoint keeps its DNS records in the same dialog.
 */
export function EndpointDialog({
  clusterId,
  existing,
  backends,
  certificates,
  canChange,
  onClose,
  onSaved,
}: {
  clusterId: string;
  existing: LbEndpoint | null;
  backends: LbBackend[];
  certificates: LbCertificate[];
  canChange: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState<EndpointDraft>(() => draftFrom(existing));
  const [checks, setChecks] = useState({ cloudflare: false, technitium: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "dns" once a new endpoint is saved and its records are being reported: the form is no longer offered, so it cannot be saved twice.
  const [stage, setStage] = useState<"form" | "dns">("form");
  const [savedId, setSavedId] = useState<string | null>(existing?.id ?? null);
  const [dnsResults, setDnsResults] = useState<LbDnsResult["results"] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const idBase = existing ? `lb-ep-${existing.id}` : "lb-ep-new";
  const names = parseNames(d.names);
  const usable = certificates.filter((c) => c.status === "issued" && names.every((n) => certCovers(c.names, n)));
  const creating = !existing;

  function set<K extends keyof EndpointDraft>(key: K, value: EndpointDraft[K]) {
    setD((prev) => ({ ...prev, [key]: value }));
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    // Never preselected: the first of the list is as likely as not the wrong place to send a site.
    if (!d.backendId) {
      setError("Choose the backend that gets this traffic.");
      return;
    }
    if (d.https && !d.certificateId) {
      setError("Choose a certificate for HTTPS, or turn HTTPS off.");
      return;
    }
    const parsed = lbEndpointInputSchema.safeParse({
      domain: names[0] ?? "",
      aliases: names.slice(1),
      pathPrefix: d.pathPrefix.trim(),
      backendId: d.backendId,
      https: d.https,
      redirectHttp: d.https ? d.redirectHttp : false,
      certificateId: d.https ? d.certificateId : null,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue?.message ?? "Check the endpoint.");
      return;
    }
    setBusy(true);
    const res = existing
      ? await lbCall<LbEndpoint>("PUT", `endpoints/${existing.id}`, parsed.data)
      : await lbCall<LbEndpoint>("POST", `clusters/${clusterId}/endpoints`, parsed.data);
    if (!res.ok) {
      setBusy(false);
      setError(res.message);
      return;
    }
    const id = res.data.id;
    setSavedId(id);
    if (existing) {
      setBusy(false);
      setNotice("Endpoint saved. Review and apply to send it to the nodes.");
      onSaved();
      return;
    }
    if (!checks.cloudflare && !checks.technitium) {
      setBusy(false);
      onSaved();
      return;
    }
    setStage("dns");
    const dns = await postDns(id, { ...checks, replaceExisting: false });
    setBusy(false);
    if (!dns.ok) {
      setError(`The endpoint was saved, but its DNS records were not made: ${dns.message}. Add them from the endpoint's DNS section later.`);
      return;
    }
    setDnsResults(dns.data.results);
  }

  const title = existing ? `Edit ${existing.domain}${existing.pathPrefix}` : "Add an endpoint";

  return (
    <DialogFrame onClose={onClose} label={title} overlayClassName="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" className={lbDialog}>
      <form onSubmit={save} className="space-y-5" noValidate>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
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

        {stage === "dns" ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-700 dark:text-slate-300">The endpoint was saved. Its DNS records:</p>
            {dnsResults && savedId ? (
              <DnsResultsView endpointId={savedId} results={dnsResults} onChanged={() => setNotice("DNS records updated.")} />
            ) : null}
            <div className="flex justify-end">
              <button type="button" className={lbBtnPrimary} onClick={onSaved}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {backends.length === 0 ? (
              <p className={lbWarn}>Add a backend first. An endpoint sends its traffic to one.</p>
            ) : null}
            <fieldset disabled={!canChange || busy} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor={`${idBase}-domain`} className={lbLabel}>
                    Domain names
                  </label>
                  <input id={`${idBase}-domain`} className={lbInput} value={d.names} placeholder="example.org, www.example.org" onChange={(e) => set("names", e.target.value)} />
                  <p className={lbHint}>One or more host names, separated by commas or spaces. A wildcard such as *.example.org needs DNS validation for its certificate.</p>
                </div>
                <div>
                  <label htmlFor={`${idBase}-path`} className={lbLabel}>
                    Path prefix (optional)
                  </label>
                  <input id={`${idBase}-path`} className={lbInput} value={d.pathPrefix} placeholder="/api" onChange={(e) => set("pathPrefix", e.target.value)} />
                  <p className={lbHint}>Leave empty for the whole host.</p>
                </div>
              </div>
              <div>
                <label htmlFor={`${idBase}-backend`} className={lbLabel}>
                  Send traffic to
                </label>
                <select id={`${idBase}-backend`} className={lbInput} value={d.backendId} onChange={(e) => set("backendId", e.target.value)}>
                  <option value="">Choose a backend</option>
                  {backends.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">HTTPS</legend>
                <label className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={d.https} onChange={(e) => set("https", e.target.checked)} />
                  Serve this address over HTTPS
                </label>
                {d.https ? (
                  <>
                    <div>
                      <label htmlFor={`${idBase}-cert`} className={lbLabel}>
                        Certificate
                      </label>
                      <select id={`${idBase}-cert`} className={lbInput} value={d.certificateId} onChange={(e) => set("certificateId", e.target.value)}>
                        <option value="">Choose a certificate</option>
                        {usable.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.names.join(", ")}
                          </option>
                        ))}
                      </select>
                      {usable.length === 0 ? (
                        <p className={lbHint}>
                          No issued certificate covers every name yet. Request one on the Certificates page first.
                        </p>
                      ) : null}
                    </div>
                    <label className="inline-flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={d.redirectHttp} onChange={(e) => set("redirectHttp", e.target.checked)} />
                      Redirect plain HTTP to HTTPS
                    </label>
                  </>
                ) : null}
              </fieldset>

              {creating ? (
                <DnsProviderChecks idBase={`${idBase}-dns`} value={checks} onChange={setChecks} disabled={busy} />
              ) : null}
            </fieldset>

            <div className="flex flex-wrap justify-end gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
              <button type="button" className={lbBtnSecondary} onClick={onClose}>
                {existing ? "Close" : "Cancel"}
              </button>
              {canChange ? (
                <button type="submit" className={lbBtnPrimary} disabled={busy || backends.length === 0}>
                  {busy ? "Saving..." : "Save endpoint"}
                </button>
              ) : null}
            </div>
          </>
        )}
      </form>

      {existing && canChange ? (
        <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800">
          <DnsRecordsSection endpointId={existing.id} canChange={canChange} />
        </div>
      ) : null}
    </DialogFrame>
  );
}
