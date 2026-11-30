"use client";

import { useCallback, useEffect, useState } from "react";
import type { LbAdoptResult, LbAdoptable } from "@lampstand/shared";
import { lbCall } from "../routing/lb-client";
import { lbBtnPrimary, lbBtnSecondary, lbCard, lbError, lbMuted, lbOk, lbTable, lbTableWrap, lbTd, lbTh, lbWarn } from "../routing/lb-ui";

type RouteRow = LbAdoptable["routes"][number];
type BackendRow = LbAdoptable["backends"][number];

const routeKey = (r: Pick<RouteRow, "domain" | "pathPrefix">) => `${r.domain}|${r.pathPrefix}`;

/**
 * Adoption: objects already in a node's HAProxy configuration that Lampstand can take under management. Adopting changes
 * nothing on the nodes; the configuration stays as it is until the next apply. Objects that are not ticked are never touched.
 */
export function AdoptClient({ clusterId, canChange }: { clusterId: string; canChange: boolean }) {
  const [data, setData] = useState<LbAdoptable | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<{ backends: Set<string>; routes: Set<string> }>({ backends: new Set(), routes: new Set() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LbAdoptResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await lbCall<LbAdoptable>("GET", `clusters/${clusterId}/adoptable`);
    setLoading(false);
    if (!res.ok) {
      setLoadError(res.message);
      return;
    }
    setLoadError(null);
    setData(res.data);
    // Keep only ticks on objects that are still adoptable.
    setPicked((prev) => ({
      backends: new Set([...prev.backends].filter((n) => res.data.backends.some((b) => b.name === n && b.supported && !b.managed))),
      routes: new Set([...prev.routes].filter((k) => res.data.routes.some((r) => routeKey(r) === k && r.supported && !r.managed))),
    }));
  }, [clusterId]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggle(set: "backends" | "routes", key: string, on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev[set]);
      if (on) next.add(key);
      else next.delete(key);
      return { ...prev, [set]: next };
    });
  }

  async function adopt() {
    setBusy(true);
    setError(null);
    setResult(null);
    const routes = (data?.routes ?? []).filter((r) => picked.routes.has(routeKey(r))).map((r) => ({ domain: r.domain, pathPrefix: r.pathPrefix }));
    const res = await lbCall<LbAdoptResult>("POST", `clusters/${clusterId}/adopt`, { backends: [...picked.backends], routes });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setResult(res.data);
    setPicked({ backends: new Set(), routes: new Set() });
    void load();
  }

  const count = picked.backends.size + picked.routes.size;
  const adoptable = (data?.backends ?? []).length + (data?.routes ?? []).length;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Adopt existing objects</h2>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Backends and routes already in the nodes' HAProxy configuration can be taken under Lampstand's management. Adopting does not change any node: the
          configuration stays as it is until the next apply. Objects you do not tick are never touched.
        </p>
      </div>

      {!canChange ? <p className={lbWarn}>Only a load balancer admin can adopt objects. You can see what is there.</p> : null}
      {loadError ? (
        <p role="alert" className={lbError}>
          {loadError}
        </p>
      ) : null}
      {result ? (
        <div role="status" className={lbOk}>
          <p>
            Adopted {result.adoptedBackends} backend{result.adoptedBackends === 1 ? "" : "s"} and {result.adoptedRoutes} route{result.adoptedRoutes === 1 ? "" : "s"}.
          </p>
          {result.skipped.length > 0 ? (
            <div className="mt-2">
              <p className="font-medium">Skipped:</p>
              <ul className="ml-5 list-disc">
                {result.skipped.map((s) => (
                  <li key={s.object}>
                    {s.object}: {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className={lbError}>
          {error}
        </p>
      ) : null}

      {data && adoptable === 0 && !loading ? <p className={lbMuted}>Nothing unmanaged was found on the nodes.</p> : null}

      {data && data.backends.length > 0 ? (
        <section aria-labelledby="lb-adopt-backends" className="space-y-2">
          <h3 id="lb-adopt-backends" className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Backends
          </h3>
          <ObjectTable
            caption="Backends found on the nodes"
            head={["Backend", "Status"]}
            rows={data.backends.map((b: BackendRow) => ({
              key: b.name,
              label: b.name,
              status: b.managed ? "Managed by Lampstand" : b.supported ? "Can be adopted" : `Cannot be adopted: ${b.reason ?? "unsupported settings"}`,
              disabled: !canChange || b.managed || !b.supported,
              checked: b.managed || picked.backends.has(b.name),
              onToggle: (on) => toggle("backends", b.name, on),
            }))}
          />
        </section>
      ) : null}

      {data && data.routes.length > 0 ? (
        <section aria-labelledby="lb-adopt-routes" className="space-y-2">
          <h3 id="lb-adopt-routes" className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Routes
          </h3>
          <ObjectTable
            caption="Routes found on the nodes"
            head={["Address", "Status"]}
            rows={data.routes.map((r) => ({
              key: routeKey(r),
              label: `${r.domain}${r.pathPrefix}`,
              extra: r.backend,
              status: r.managed ? "Managed by Lampstand" : r.supported ? "Can be adopted" : `Cannot be adopted: ${r.reason ?? "unsupported settings"}`,
              disabled: !canChange || r.managed || !r.supported,
              checked: r.managed || picked.routes.has(routeKey(r)),
              onToggle: (on) => toggle("routes", routeKey(r), on),
            }))}
          />
        </section>
      ) : null}

      {data ? (
        <div className={lbCard + " flex flex-wrap items-center gap-3"}>
          <button type="button" className={lbBtnPrimary} disabled={!canChange || busy || count === 0} onClick={() => void adopt()}>
            {busy ? "Adopting..." : `Adopt ${count} selected`}
          </button>
          <button type="button" className={lbBtnSecondary} disabled={loading} onClick={() => void load()}>
            {loading ? "Reading..." : "Read the nodes again"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

interface ObjectRow {
  key: string;
  label: string;
  extra?: string;
  status: string;
  disabled: boolean;
  checked: boolean;
  onToggle: (on: boolean) => void;
}

function ObjectTable({ caption, head, rows }: { caption: string; head: string[]; rows: ObjectRow[] }) {
  return (
    <div className={lbTableWrap} tabIndex={0} role="region" aria-label={`${caption}, scrolls sideways on small screens`}>
      <table className={lbTable}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-slate-50 dark:bg-slate-900">
          <tr>
            <th scope="col" className={lbTh}>
              <span className="sr-only">Adopt</span>
            </th>
            {head.map((h) => (
              <th key={h} scope="col" className={lbTh}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.key}>
              <td className={lbTd}>
                <input
                  type="checkbox"
                  aria-label={`Adopt ${r.label}`}
                  checked={r.checked}
                  disabled={r.disabled}
                  onChange={(e) => r.onToggle(e.target.checked)}
                  className="h-4 w-4"
                />
              </td>
              <td className={lbTd}>
                <span className="font-medium">{r.label}</span>
                {r.extra ? <div className={lbMuted}>to {r.extra}</div> : null}
              </td>
              <td className={lbTd}>{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
