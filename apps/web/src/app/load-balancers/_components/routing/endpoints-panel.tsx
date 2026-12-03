"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { LbBackend, LbCertificate, LbEndpoint } from "@lampstand/shared";
import { EndpointDialog } from "./endpoint-dialog";
import { EndpointDeleteDialog } from "./endpoint-delete";
import { lbBtnPrimary, lbError, lbIconBtn, lbMuted, lbOk, lbTable, lbTableWrap, lbTd, lbTh, lbWarn } from "./lb-ui";

const STATE_TEXT: Record<LbEndpoint["state"], string> = {
  pending: "Waiting for the next apply",
  live: "Live on every node",
  error: "Error",
};

/** An endpoint that wants HTTPS but is held back (the note names why): it is not waiting for an apply, it is waiting for something else. */
function httpsHeld(e: LbEndpoint): boolean {
  return e.https && e.state !== "error" && (e.lastError ?? "").startsWith("HTTPS is off");
}

export function EndpointsPanel({
  clusterId,
  endpoints,
  backends,
  certificates,
  canChange,
  onChanged,
}: {
  clusterId: string;
  endpoints: LbEndpoint[];
  backends: LbBackend[];
  certificates: LbCertificate[];
  canChange: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<LbEndpoint | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<LbEndpoint | null>(null);

  return (
    <section aria-labelledby="lb-endpoints-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="lb-endpoints-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Endpoints
          </h2>
          <p className={lbMuted}>The addresses clients use. Each sends traffic to one backend.</p>
        </div>
        {canChange ? (
          <button type="button" className={lbBtnPrimary} onClick={() => setEditing(null)}>
            <Plus className="mr-1 inline h-4 w-4" aria-hidden /> Add endpoint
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
      {backends.length === 0 ? <p className={lbWarn}>Add a backend before adding an endpoint.</p> : null}

      {endpoints.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No endpoints yet.
        </p>
      ) : (
        <div className={lbTableWrap} tabIndex={0} role="region" aria-label="Endpoints, scrolls sideways on small screens">
          <table className={lbTable}>
            <caption className="sr-only">Endpoints of this cluster</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={lbTh}>
                  Address
                </th>
                <th scope="col" className={lbTh}>
                  Backend
                </th>
                <th scope="col" className={lbTh}>
                  HTTPS
                </th>
                <th scope="col" className={lbTh}>
                  State
                </th>
                {canChange ? (
                  <th scope="col" className={lbTh}>
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {endpoints.map((e) => {
                const cert = e.certificateId ? certificates.find((c) => c.id === e.certificateId) : null;
                return (
                  <tr key={e.id}>
                    <td className={lbTd}>
                      <span className="font-medium">{e.domain}</span>
                      {e.pathPrefix ? <span className={lbMuted}> {e.pathPrefix}</span> : null}
                    </td>
                    <td className={lbTd}>{e.backendName}</td>
                    <td className={lbTd}>
                      {e.https ? (
                        <>
                          On{cert ? <span className={lbMuted}> with {cert.names.join(", ")}</span> : null}
                          {e.redirectHttp ? <div className={lbMuted}>HTTP redirects here</div> : null}
                        </>
                      ) : (
                        "Off"
                      )}
                    </td>
                    <td className={lbTd}>
                      {httpsHeld(e) ? (
                        <>
                          <span>HTTP only for now</span>
                          <div className="text-xs text-amber-800 dark:text-amber-300">
                            {e.lastError}. Open Certificates and use Re-check to look at what each node serves.
                          </div>
                        </>
                      ) : (
                        <>
                          <span className={e.state === "error" ? "text-rose-700 dark:text-rose-300" : undefined}>{STATE_TEXT[e.state]}</span>
                          {e.lastError ? <div className="text-xs text-rose-700 dark:text-rose-300">{e.lastError}</div> : null}
                        </>
                      )}
                    </td>
                    {canChange ? (
                      <td className={lbTd}>
                        <div className="flex gap-2">
                          <button type="button" aria-label={`Edit endpoint ${e.domain}${e.pathPrefix}`} className={lbIconBtn} onClick={() => setEditing(e)}>
                            <Pencil className="h-4 w-4" aria-hidden />
                          </button>
                          <button type="button" aria-label={`Delete endpoint ${e.domain}${e.pathPrefix}`} className={lbIconBtn} onClick={() => setDeleting(e)}>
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
      )}

      {deleting ? (
        <EndpointDeleteDialog
          endpoint={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={(message) => {
            setDeleting(null);
            setNotice(message);
            onChanged();
          }}
        />
      ) : null}

      {editing !== undefined ? (
        <EndpointDialog
          clusterId={clusterId}
          existing={editing}
          backends={backends}
          certificates={certificates}
          canChange={canChange}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            if (editing === null) setEditing(undefined);
            setNotice("Endpoint saved. Review and apply to send it to the nodes.");
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
