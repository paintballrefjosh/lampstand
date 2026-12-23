"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useId, useMemo, useState } from "react";
import { RefreshCw, Search, Plus, Pencil, Trash2 } from "lucide-react";
import {
  DNS_EDITABLE_TYPES,
  DNS_STATS_RANGES,
  type DnsEditableType,
  type DnsRecord,
  type DnsRecordData,
  type DnsHealthMonitorsResult,
  type DnsRecordWriteResult,
  type DnsPtrRefusal,
  type DnsPtrState,
  type DnsSyncAction,
  type DnsSyncPlan,
  type DnsSyncRun,
  type DnsSyncStatus,
  type DnsStats,
  type DnsStatsRange,
  type DnsSummary,
  type DnsTopEntry,
  type DnsZone,
} from "@lampstand/shared";
import { useCanWrite, inputCls, cardCls, fmtTime, StatusLine, Modal, Field } from "@/app/monitoring/network-cisco/cisco-ui";
import { usePoll } from "@/lib/use-poll";

type View = "overview" | "records" | "sync";

const RANGE_LABELS: Record<DnsStatsRange, string> = {
  LastHour: "Last hour",
  LastDay: "Last 24h",
  LastWeek: "Last 7 days",
  LastMonth: "Last 30 days",
};

const fmtNum = (n: number): string => n.toLocaleString();
const pctOf = (part: number, whole: number): string =>
  whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";

async function getJson<T>(url: string): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const r = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (r.ok) return { ok: true, data: (await r.json()) as T };
    const body = (await r.json().catch(() => null)) as { message?: unknown } | null;
    return { ok: false, error: typeof body?.message === "string" ? body.message : `HTTP ${r.status}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export default function DnsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>}>
      <DnsPageInner />
    </Suspense>
  );
}

function DnsPageInner() {
  const canWrite = useCanWrite();
  const [summary, setSummary] = useState<DnsSummary | null>(null);
  // `?view=`, `?zone=` and `?q=` drive the page so search results can deep-link
  // here, including while the tab is already open. The page's own
  // history.replaceState updates feed back through useSearchParams with the
  // values the state already holds, so those round-trips are no-ops.
  const params = useSearchParams();
  const paramZone = params.get("zone");
  const paramQ = params.get("q") ?? "";
  const rawView = params.get("view");
  const paramView: View = rawView === "sync" ? "sync" : rawView === "records" || paramZone ? "records" : "overview";
  const [view, setView] = useState<View>(paramView);
  useEffect(() => setView(paramView), [paramView]);

  const loadSummary = useCallback(async () => {
    const r = await getJson<DnsSummary>("/api/dns/summary");
    if (r.ok) setSummary(r.data);
  }, []);

  usePoll(loadSummary, 30_000);

  if (!summary) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;

  if (!summary.configured) {
    return (
      <div className="rounded-md border border-dashed border-slate-300 p-10 text-center dark:border-slate-700">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          DNS is not configured. Set the Technitium primary URL and API token under{" "}
          {canWrite ? (
            <Link href="/dns/settings" className="font-medium text-brand-700 hover:underline dark:text-brand-300">
              DNS settings
            </Link>
          ) : (
            <span className="font-medium">DNS settings</span>
          )}
          .
        </p>
      </div>
    );
  }

  const switchView = (v: View) => {
    setView(v);
    const url = new URL(window.location.href);
    url.searchParams.set("view", v);
    if (v !== "records") {
      url.searchParams.delete("zone");
      url.searchParams.delete("q");
    }
    window.history.replaceState(null, "", url);
  };

  return (
    <div className="space-y-5">
      <ServerHeader summary={summary} onRefresh={() => void loadSummary()} />

      <div className="flex gap-1 text-sm" role="tablist">
        {(["overview", "records", "sync"] as const).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => switchView(v)}
            className={`rounded-md px-3 py-1.5 font-medium ${
              view === v
                ? "bg-brand-600 text-white"
                : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
          >
            {v === "overview" ? "Overview" : v === "records" ? "Records" : "IPAM sync"}
          </button>
        ))}
      </div>

      {!summary.reachable ? null : view === "overview" ? (
        <Overview summary={summary} canWrite={canWrite} />
      ) : view === "sync" ? (
        <SyncView canWrite={canWrite} />
      ) : (
        <Records paramZone={paramZone} paramQ={paramQ} canWrite={canWrite} />
      )}
    </div>
  );
}

function ServerHeader({ summary, onRefresh }: { summary: DnsSummary; onRefresh: () => void }) {
  const ok = summary.reachable;
  return (
    <section className={`${cardCls} flex flex-wrap items-center justify-between gap-3`}>
      <div className="flex items-center gap-3">
        <span
          className={`h-2.5 w-2.5 rounded-full ${ok ? (summary.unreachableNodes > 0 ? "bg-amber-500" : "bg-emerald-500") : "bg-rose-500"}`}
          aria-hidden
        />
        <div>
          <div className="text-sm font-medium">
            {ok ? (summary.server ?? "Technitium") : "Primary unreachable"}
            {ok && summary.version ? (
              <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">Technitium {summary.version}</span>
            ) : null}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {ok
              ? `${summary.zoneCount} zone${summary.zoneCount === 1 ? "" : "s"} · ${
                  summary.clustered ? "cluster" : "single node, not clustered"
                }`
              : summary.error}
          </div>
        </div>
      </div>
      <button
        onClick={onRefresh}
        title="Refresh"
        className="rounded-sm p-1.5 text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      >
        <RefreshCw className="h-4 w-4" />
      </button>
    </section>
  );
}

const NODE_STATE_CLS: Record<string, string> = {
  Self: "bg-emerald-500",
  Connected: "bg-emerald-500",
  Unreachable: "bg-rose-500",
};

function Overview({ summary, canWrite }: { summary: DnsSummary; canWrite: boolean }) {
  const [range, setRange] = useState<DnsStatsRange>("LastDay");
  const [stats, setStats] = useState<DnsStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await getJson<DnsStats>(`/api/dns/stats?range=${range}`);
    if (r.ok) {
      setStats(r.data);
      setError(null);
    } else {
      setError(r.error);
    }
  }, [range]);

  usePoll(load, 60_000);

  const t = stats?.totals;
  const tiles = t
    ? [
        { label: "Queries", value: fmtNum(t.queries), tone: "text-slate-900 dark:text-slate-100" },
        { label: "Blocked", value: pctOf(t.blocked, t.queries), sub: fmtNum(t.blocked), tone: "text-amber-700 dark:text-amber-400" },
        { label: "Cached", value: pctOf(t.cached, t.queries), sub: fmtNum(t.cached), tone: "text-slate-900 dark:text-slate-100" },
        {
          label: "Failures",
          value: fmtNum(t.serverFailure),
          sub: `${fmtNum(t.nxDomain)} NXDOMAIN`,
          tone: t.serverFailure > 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-900 dark:text-slate-100",
        },
        { label: "Clients", value: fmtNum(t.clients), tone: "text-slate-900 dark:text-slate-100" },
      ]
    : [];

  return (
    <div className="space-y-5">
      {summary.nodes ? (
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Cluster nodes</h2>
          <div tabIndex={0} role="region" aria-label="DNS cluster nodes" className="overflow-x-auto rounded-md border border-slate-300 dark:border-slate-800">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-2">Node</th>
                  <th className="px-3 py-2">IP</th>
                  <th className="px-3 py-2">Role</th>
                  <th className="px-3 py-2">State</th>
                  <th className="px-3 py-2">Version</th>
                  <th className="px-3 py-2">Last seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {summary.nodes.map((n) => (
                  <tr key={n.name}>
                    <td className="px-3 py-2 font-medium">{n.name}</td>
                    <td className="px-3 py-2 font-mono text-xs">{n.ipAddress ?? "—"}</td>
                    <td className="px-3 py-2">{n.type}</td>
                    <td className="px-3 py-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                        <span className={`h-2 w-2 rounded-full ${NODE_STATE_CLS[n.state] ?? "bg-amber-500"}`} aria-hidden />
                        {n.state === "Self" ? "This node" : n.state}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs">{n.version ?? "—"}</td>
                    <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{n.state === "Self" ? "—" : fmtTime(n.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : summary.clustered ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Node list unavailable: the API token needs View on Administration in Technitium.
        </p>
      ) : null}

      {canWrite ? <HealthMonitorsCard summary={summary} /> : null}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Queries{stats ? (stats.cluster ? " · whole cluster" : " · this node") : ""}
          </h2>
          <select
            value={range}
            onChange={(e) => setRange(e.target.value as DnsStatsRange)}
            className={`${inputCls} py-1`}
            aria-label="Stats range"
          >
            {DNS_STATS_RANGES.map((r) => (
              <option key={r} value={r}>
                {RANGE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
        {error ? <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p> : null}
        {stats ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {tiles.map((tile) => (
                <div key={tile.label} className={cardCls}>
                  <div className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{tile.label}</div>
                  <div className={`mt-1 text-2xl font-semibold tabular-nums ${tile.tone}`}>{tile.value}</div>
                  {tile.sub ? <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">{tile.sub}</div> : null}
                </div>
              ))}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <TopList title="Top clients" rows={stats.topClients} showDomain />
              <TopList title="Top domains" rows={stats.topDomains} />
              <TopList title="Top blocked" rows={stats.topBlockedDomains} />
            </div>
          </>
        ) : !error ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
        ) : null}
      </section>
    </div>
  );
}

/**
 * One-click `dns` uptime monitors, one per node, each resolving a canary TXT
 * record through that node. A dead node, or a secondary that stopped getting
 * zone transfers, then opens an incident like any other monitor.
 */
function HealthMonitorsCard({ summary }: { summary: DnsSummary }) {
  const defaultIps = (summary.nodes ?? []).map((n) => n.ipAddress).filter((ip): ip is string => Boolean(ip));
  const [ips, setIps] = useState(defaultIps.join(", "));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const create = async () => {
    setBusy(true);
    setMsg(null);
    const nodes = ips
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const r = await fetch("/api/dns/health-monitors", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(nodes.length ? { nodes } : {}),
      });
      const body = (await r.json().catch(() => null)) as DnsHealthMonitorsResult | null;
      if (!r.ok || !body) {
        setMsg({ ok: false, text: errorText(body, r.status) });
        return;
      }
      const made = body.created.length;
      const had = body.existing.length;
      setMsg({
        ok: true,
        text: `${made} monitor${made === 1 ? "" : "s"} created${had ? `, ${had} already existed` : ""}. Each resolves ${body.canary} through its node.`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={cardCls}>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Health monitors</h2>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        Adds a DNS uptime monitor per node (shown under{" "}
        <Link href="/monitoring" className="font-medium text-brand-700 hover:underline dark:text-brand-300">
          Services
        </Link>
        ) that resolves a canary record through it, so a dead node or a secondary that stopped receiving zone
        transfers opens an incident.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-1">
          <span className="text-xs text-slate-500 dark:text-slate-400">Node IPs</span>
          <input
            value={ips}
            onChange={(e) => setIps(e.target.value)}
            placeholder="10.0.0.53, 10.0.1.53"
            className={`${inputCls} mt-1 block w-full font-mono`}
          />
        </label>
        <button
          onClick={() => void create()}
          disabled={busy}
          className="rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {busy ? "Creating…" : "Create health monitors"}
        </button>
      </div>
      {msg ? (
        <p className={`mt-2 text-xs ${msg.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600 dark:text-rose-400"}`}>{msg.text}</p>
      ) : null}
    </section>
  );
}

function TopList({ title, rows, showDomain }: { title: string; rows: DnsTopEntry[]; showDomain?: boolean }) {
  const max = rows.reduce((m, r) => Math.max(m, r.hits), 0);
  return (
    <div className={cardCls}>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">None in this range.</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.name} className="text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate font-mono" title={r.name}>
                  {showDomain && r.domain ? r.domain : r.name}
                </span>
                <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{fmtNum(r.hits)}</span>
              </div>
              <div className="mt-0.5 h-1 rounded-sm bg-slate-100 dark:bg-slate-800">
                <div className="h-1 rounded-sm bg-brand-500" style={{ width: `${max > 0 ? (r.hits / max) * 100 : 0}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ZONE_FLAG_CLS = "rounded-sm bg-rose-100 px-1 text-[10px] font-medium text-rose-700 dark:bg-rose-900/40 dark:text-rose-300";

/** Turn an API error body (Nest message string, or a zod `flatten()`) into one line. */
function errorText(body: unknown, status: number): string {
  const b = body as { message?: unknown; formErrors?: unknown; fieldErrors?: unknown } | null;
  if (typeof b?.message === "string") return b.message;
  const parts: string[] = [];
  if (Array.isArray(b?.formErrors)) parts.push(...(b.formErrors as string[]));
  if (b?.fieldErrors && typeof b.fieldErrors === "object") {
    for (const [field, msgs] of Object.entries(b.fieldErrors as Record<string, string[]>)) {
      parts.push(`${field}: ${msgs.join(", ")}`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : `Request failed (HTTP ${status})`;
}

/** Returns the error to show, or null. `onAnswer` gets the answer's body, refused or not. */
async function sendJson(url: string, method: string, body: unknown, onAnswer?: (answer: unknown) => void): Promise<string | null> {
  try {
    const r = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer: unknown = await r.json().catch(() => null);
    onAnswer?.(answer);
    return r.ok ? null : errorText(answer, r.status);
  } catch (err) {
    return (err as Error).message;
  }
}

function Records({ paramZone, paramQ, canWrite }: { paramZone: string | null; paramQ: string; canWrite: boolean }) {
  const [zones, setZones] = useState<DnsZone[] | null>(null);
  const [zone, setZone] = useState<string | null>(paramZone);
  const [records, setRecords] = useState<DnsRecord[] | null>(null);
  const [q, setQ] = useState(paramQ);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<{ mode: "create" } | { mode: "edit"; record: DnsRecord } | null>(null);
  const [deleting, setDeleting] = useState<DnsRecord | null>(null);
  const [newZone, setNewZone] = useState(false);

  // A search-result click while this view is open changes the URL params.
  useEffect(() => {
    if (paramZone) setZone(paramZone);
  }, [paramZone]);
  useEffect(() => {
    setQ(paramQ);
  }, [paramQ]);

  const loadZones = useCallback(async () => {
    const r = await getJson<DnsZone[]>("/api/dns/zones");
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setZones(r.data);
    // Default to the first Primary zone that isn't a reverse zone.
    setZone(
      (cur) =>
        cur ??
        r.data.find((z) => z.type === "Primary" && !z.name.endsWith(".arpa"))?.name ??
        r.data[0]?.name ??
        null,
    );
  }, []);

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  const loadRecords = useCallback(async () => {
    if (!zone) return;
    setRecords(null);
    const r = await getJson<DnsRecord[]>(`/api/dns/zones/${encodeURIComponent(zone)}/records`);
    if (r.ok) {
      setRecords(r.data);
      setError(null);
    } else {
      setError(r.error);
    }
  }, [zone]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  // Keep the URL shareable (and matching what search deep-links to).
  useEffect(() => {
    if (!zone) return;
    const url = new URL(window.location.href);
    url.searchParams.set("view", "records");
    url.searchParams.set("zone", zone);
    if (q) url.searchParams.set("q", q);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", url);
  }, [zone, q]);

  const filtered = useMemo(() => {
    if (!records) return null;
    const needle = q.trim().toLowerCase();
    if (!needle) return records;
    return records.filter(
      (r) =>
        r.name.toLowerCase().includes(needle) ||
        r.value.toLowerCase().includes(needle) ||
        r.type.toLowerCase() === needle ||
        (r.comments ?? "").toLowerCase().includes(needle),
    );
  }, [records, q]);

  // Show names relative to the zone ("@" for the apex) — the zone is in the picker.
  const rel = (name: string): string => {
    if (!zone) return name;
    if (name === zone) return "@";
    return name.endsWith(`.${zone}`) ? name.slice(0, -(zone.length + 1)) : name;
  };

  // Only primary zones accept edits; secondaries are read-only copies.
  const zoneInfo = zones?.find((z) => z.name === zone) ?? null;
  const zoneWritable = canWrite && zoneInfo?.type === "Primary";

  if (error && !zones) return <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p>;
  if (!zones) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>;
  if (zones.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-500 dark:text-slate-400">No zones on this server yet.</p>
        {canWrite ? (
          <button onClick={() => setNewZone(true)} className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700">
            <Plus className="h-4 w-4" /> New zone
          </button>
        ) : null}
        {newZone ? (
          <NewZoneForm
            onClose={() => setNewZone(false)}
            onCreated={async (name) => {
              setNewZone(false);
              await loadZones();
              setZone(name);
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
      <nav className="space-y-0.5 text-sm" aria-label="Zones">
        {canWrite ? (
          <button
            onClick={() => setNewZone(true)}
            className="mb-1 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 px-2 py-1.5 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> New zone
          </button>
        ) : null}
        {zones.map((z) => (
          <button
            key={z.name}
            onClick={() => {
              setZone(z.name);
              setStatus(null);
            }}
            aria-current={zone === z.name ? "true" : undefined}
            className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left ${
              zone === z.name
                ? "bg-brand-50 font-medium text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                : "hover:bg-slate-100 dark:hover:bg-slate-800"
            }`}
          >
            <span className="min-w-0">
              <span className={`block truncate font-mono text-xs ${z.disabled ? "line-through text-slate-600 dark:text-slate-400" : ""}`} title={z.name}>
                {z.name}
              </span>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">{z.type}</span>
            </span>
            <span className="flex shrink-0 gap-1">
              {z.syncFailed ? <span className={ZONE_FLAG_CLS} title="Last zone transfer failed">sync</span> : null}
              {z.notifyFailed ? <span className={ZONE_FLAG_CLS} title="NOTIFY to a secondary failed">notify</span> : null}
              {z.isExpired ? <span className={ZONE_FLAG_CLS} title="Secondary copy expired">expired</span> : null}
            </span>
          </button>
        ))}
      </nav>

      <div className="min-w-0 space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by name, value or type"
              className={`${inputCls} w-full pl-8`}
              aria-label="Filter records"
            />
          </div>
          <button
            onClick={() => void loadRecords()}
            title="Reload records"
            className="rounded-sm p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          {zoneWritable ? (
            <button
              onClick={() => {
                setStatus(null);
                setEditing({ mode: "create" });
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
            >
              <Plus className="h-4 w-4" /> Add record
            </button>
          ) : null}
        </div>

        {canWrite && zoneInfo && zoneInfo.type !== "Primary" ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            This is a {zoneInfo.type.toLowerCase()} zone; edit its records on the zone&apos;s primary.
          </p>
        ) : null}
        <StatusLine status={status} />
        {error ? <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p> : null}

        {!filtered ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
        ) : (
          <div tabIndex={0} role="region" aria-label="Records in this zone" className="overflow-x-auto rounded-md border border-slate-300 dark:border-slate-800">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Value</th>
                  <th className="px-3 py-2 text-right">TTL</th>
                  {zoneWritable ? <th className="px-3 py-2 text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={zoneWritable ? 5 : 4} className="px-3 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                      {records && records.length > 0 ? "No records match the filter." : "This zone has no records."}
                    </td>
                  </tr>
                ) : (
                  filtered.map((r, i) => (
                    <tr
                      key={`${r.name}|${r.type}|${r.value}|${i}`}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-900 ${r.disabled ? "italic text-slate-600 dark:text-slate-400" : ""}`}
                    >
                      <td className="px-3 py-1.5 font-mono text-xs" title={r.name}>
                        {rel(r.name)}
                        {r.managed ? (
                          <span className="ml-1.5 rounded-sm bg-indigo-100 px-1 font-sans text-[10px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                            managed
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-1.5 text-xs font-medium">{r.type}</td>
                      <td className="px-3 py-1.5 font-mono text-xs break-all">
                        {r.value}
                        {r.comments ? <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">{r.comments}</div> : null}
                      </td>
                      <td className="px-3 py-1.5 text-right text-xs tabular-nums text-slate-500 dark:text-slate-400">{r.ttl}</td>
                      {zoneWritable ? (
                        <td className="px-3 py-1.5">
                          {r.data && !r.managed ? (
                            <div className="flex items-center justify-end gap-1">
                              <button
                                onClick={() => {
                                  setStatus(null);
                                  setEditing({ mode: "edit", record: r });
                                }}
                                title="Edit record"
                                className="rounded-sm p-1.5 text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button
                                onClick={() => {
                                  setStatus(null);
                                  setDeleting(r);
                                }}
                                title="Delete record"
                                className="rounded-sm p-1.5 text-slate-500 dark:text-slate-400 hover:bg-rose-100 hover:text-rose-700 dark:hover:bg-rose-900/40 dark:hover:text-rose-300"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        {filtered && records ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {filtered.length} of {records.length} records. DNSSEC signing records are hidden.
          </p>
        ) : null}
      </div>

      {newZone ? (
        <NewZoneForm
          onClose={() => setNewZone(false)}
          onCreated={async (name) => {
            setNewZone(false);
            setStatus({ ok: true, text: `Created zone ${name}.` });
            await loadZones();
            setZone(name);
          }}
        />
      ) : null}

      {editing && zone ? (
        <RecordForm
          zone={zone}
          record={editing.mode === "edit" ? editing.record : null}
          relName={rel}
          onClose={() => setEditing(null)}
          onSaved={async (saved, zoneCreated) => {
            setEditing(null);
            setStatus(saved);
            await Promise.all([loadRecords(), zoneCreated ? loadZones() : null]);
          }}
        />
      ) : null}

      {deleting && zone ? (
        <DeleteRecordDialog
          zone={zone}
          record={deleting}
          relName={rel}
          onClose={() => setDeleting(null)}
          onDeleted={async (deleted) => {
            setDeleting(null);
            setStatus(deleted);
            await loadRecords();
          }}
        />
      ) : null}
    </div>
  );
}

/** Form values as strings; converted to typed `DnsRecordData` on submit. */
interface FormState {
  type: DnsEditableType;
  name: string;
  ttl: string;
  comments: string;
  ipAddress: string;
  target: string;
  preference: string;
  text: string;
  splitText: boolean;
  createPtr: boolean;
  priority: string;
  weight: string;
  port: string;
}

function formFromRecord(r: DnsRecord | null, relName: (n: string) => string): FormState {
  const f: FormState = {
    type: "A",
    name: "",
    ttl: "3600",
    comments: "",
    ipAddress: "",
    target: "",
    preference: "10",
    text: "",
    splitText: false,
    createPtr: false,
    priority: "0",
    weight: "0",
    port: "",
  };
  if (!r || !r.data) return f;
  const d = r.data;
  f.type = d.type;
  f.name = relName(r.name);
  f.ttl = String(r.ttl);
  f.comments = r.comments ?? "";
  switch (d.type) {
    case "A":
    case "AAAA":
      f.ipAddress = d.ipAddress;
      break;
    case "CNAME":
      f.target = d.cname;
      break;
    case "PTR":
      f.target = d.ptrName;
      break;
    case "MX":
      f.preference = String(d.preference);
      f.target = d.exchange;
      break;
    case "TXT":
      f.text = d.text;
      f.splitText = d.splitText;
      break;
    case "SRV":
      f.priority = String(d.priority);
      f.weight = String(d.weight);
      f.port = String(d.port);
      f.target = d.target;
      break;
  }
  return f;
}

function dataFromForm(f: FormState): DnsRecordData {
  const n = (v: string): number => (v.trim() === "" ? Number.NaN : Number(v));
  switch (f.type) {
    case "A":
    case "AAAA":
      return { type: f.type, ipAddress: f.ipAddress.trim() };
    case "CNAME":
      return { type: "CNAME", cname: f.target.trim() };
    case "PTR":
      return { type: "PTR", ptrName: f.target.trim() };
    case "MX":
      return { type: "MX", preference: n(f.preference), exchange: f.target.trim() };
    case "TXT":
      return { type: "TXT", text: f.text, splitText: f.splitText };
    case "SRV":
      return { type: "SRV", priority: n(f.priority), weight: n(f.weight), port: n(f.port), target: f.target.trim() };
  }
}

/** The line shown after a write, including what happened to the reverse record. */
function writeStatus(done: string, ptr: DnsRecordWriteResult["ptr"], deleted = false): { ok: boolean; text: string } {
  if (!ptr) return { ok: true, text: `${done}.` };
  const zone = ptr.createdZone ? ` Created reverse zone ${ptr.zone}.` : "";
  if (ptr.error) return { ok: false, text: `${done}, but the reverse record was not fully updated: ${ptr.error}${zone}` };
  if (deleted) {
    return {
      ok: true,
      text: ptr.removed ? `${done}. Also removed reverse record ${ptr.removed}.` : `${done}. Kept reverse record ${ptr.name}.`,
    };
  }
  const was = ptr.replaced.length > 0 ? ` It pointed to ${ptr.replaced.join(", ")} before.` : "";
  const removed = ptr.removed ? ` Removed the old reverse record ${ptr.removed}.` : "";
  return { ok: true, text: `${done}.${zone} Reverse record ${ptr.name} points to ${ptr.target}.${was}${removed}` };
}

/** The API's "ask the person first" answer, when `answer` is one. */
function ptrRefusal(answer: unknown): DnsPtrRefusal | null {
  const code = (answer as { code?: unknown } | null)?.code;
  return code === "dns_ptr_exists" || code === "dns_ptr_zone_missing" ? (answer as DnsPtrRefusal) : null;
}

const sameHost = (a: string, b: string): boolean =>
  a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "");

function Switch({
  label,
  help,
  checked,
  onChange,
}: {
  label: string;
  help: React.ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-help`}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          checked ? "bg-brand-600" : "bg-slate-400 dark:bg-slate-600"
        }`}
      >
        <span
          aria-hidden
          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
            checked ? "translate-x-5.5" : "translate-x-0.5"
          }`}
        />
      </button>
      <div className="min-w-0">
        <span id={`${id}-label`} className="text-sm font-medium">
          {label}
        </span>
        <p id={`${id}-help`} className="wrap-break-word text-xs text-slate-500 dark:text-slate-400">
          {help}
        </p>
      </div>
    </div>
  );
}

const warningCls =
  "space-y-2 wrap-break-word rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200";
const secondaryBtnCls =
  "rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800";
const primaryBtnCls =
  "rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50";

/** What the save would also do to reverse DNS, with the choice to go ahead or not. Nothing has been written yet. */
function PtrQuestion({
  ask,
  busy,
  onProceed,
  onBack,
}: {
  ask: DnsPtrRefusal;
  busy: boolean;
  onProceed: () => void;
  onBack: () => void;
}) {
  const exists = ask.code === "dns_ptr_exists";
  return (
    <div className={warningCls}>
      <div role="alert" className="space-y-1">
        {ask.code === "dns_ptr_exists" ? (
          <>
            <p className="font-medium">This will overwrite an existing reverse record.</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs">
              <dt>Record</dt>
              <dd className="font-mono">{ask.name}</dd>
              <dt>Current value</dt>
              <dd className="font-mono">{ask.current.join(", ")}</dd>
              <dt>New value</dt>
              <dd className="font-mono">{ask.target}</dd>
            </dl>
          </>
        ) : (
          <>
            <p className="font-medium">The reverse zone {ask.reverseZone} does not exist.</p>
            <p className="text-xs">
              It can be created as a primary zone. The DNS server will then answer every reverse lookup in that address range
              itself.
            </p>
          </>
        )}
        <p className="text-xs">Nothing has been saved yet.</p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {/* Focus lands on the choice that changes nothing. */}
        <button type="button" autoFocus onClick={onBack} className={secondaryBtnCls}>
          {exists ? "Don't overwrite" : "Don't create"}
        </button>
        <button type="button" disabled={busy} onClick={onProceed} className={primaryBtnCls}>
          {busy ? "Saving…" : exists ? "Overwrite and save" : "Create zone and save"}
        </button>
      </div>
    </div>
  );
}

function DeleteRecordDialog({
  zone,
  record,
  relName,
  onClose,
  onDeleted,
}: {
  zone: string;
  record: DnsRecord;
  relName: (n: string) => string;
  onClose: () => void;
  onDeleted: (status: { ok: boolean; text: string }) => Promise<void>;
}) {
  const ip = record.data?.type === "A" ? record.data.ipAddress : null;
  const [state, setState] = useState<{ ptr: DnsPtrState } | { error: string } | null>(null);
  const [removePtr, setRemovePtr] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!ip) return;
    void (async () => {
      const r = await getJson<DnsPtrState>(`/api/dns/ptr?ip=${encodeURIComponent(ip)}`);
      setState(r.ok ? { ptr: r.data } : { error: r.error });
    })();
  }, [ip]);

  const remove = async () => {
    if (!record.data) return;
    setBusy(true);
    setErr(null);
    let ptr: DnsRecordWriteResult["ptr"];
    const error = await sendJson(
      `/api/dns/zones/${encodeURIComponent(zone)}/records`,
      "DELETE",
      { name: record.name, data: record.data, removePtr },
      (answer) => {
        ptr = (answer as DnsRecordWriteResult | null)?.ptr;
      },
    );
    setBusy(false);
    if (error) {
      setErr(error);
      return;
    }
    await onDeleted(writeStatus(`Deleted ${record.type} ${relName(record.name)}`, ptr, true));
  };

  const reverse = (): React.ReactNode => {
    if (!state) return <p className="text-xs text-slate-500 dark:text-slate-400">Checking for a reverse record…</p>;
    if ("error" in state) {
      return (
        <>
          <p className="text-xs text-rose-600 dark:text-rose-400">Couldn&apos;t check the reverse record: {state.error}</p>
          <Switch
            label="Also remove reverse DNS record"
            help="Removes the PTR record for this address if it points to this name."
            checked={removePtr}
            onChange={setRemovePtr}
          />
        </>
      );
    }
    const { name, editable, records } = state.ptr;
    const own = records.find((r) => sameHost(r.target, record.name));
    const note = (text: string) => <p className="wrap-break-word text-xs text-slate-600 dark:text-slate-400">{text}</p>;
    if (!own) {
      return note(
        records.length > 0
          ? `The reverse record ${name} points to ${records.map((r) => r.target).join(", ")}, not to this name. It will be kept.`
          : "This address has no reverse record.",
      );
    }
    if (own.managed) return note(`The reverse record ${name} is managed by the IPAM sync. It will be kept.`);
    if (!editable) return note(`The reverse record ${name} is in a read-only zone. It can't be changed here.`);
    return (
      <Switch
        label="Also remove reverse DNS record"
        help={`${name} points to ${own.target}. It will be ${removePtr ? "removed" : "kept"}.`}
        checked={removePtr}
        onChange={setRemovePtr}
      />
    );
  };

  return (
    <Modal title={`Delete ${record.type} record`} onClose={onClose}>
      <div className="space-y-3">
        <p className="wrap-break-word text-sm">
          Delete <span className="font-mono">{relName(record.name)}</span> → <span className="font-mono">{record.value}</span>?
        </p>
        {ip ? reverse() : null}
        {err ? <p className="text-sm text-rose-600 dark:text-rose-400">{err}</p> : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={secondaryBtnCls}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || (ip !== null && !state)}
            onClick={() => void remove()}
            className="rounded-md bg-rose-600 px-3 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {busy ? "Deleting…" : "Delete record"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const TARGET_LABEL: Partial<Record<DnsEditableType, string>> = {
  CNAME: "Points to (domain)",
  PTR: "Host name",
  MX: "Mail server",
  SRV: "Target host",
};

function NewZoneForm({ onClose, onCreated }: { onClose: () => void; onCreated: (zone: string) => void | Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const zone = name.trim().toLowerCase();
    setBusy(true);
    setErr(null);
    const e = await sendJson("/api/dns/zones", "POST", { zone });
    setBusy(false);
    if (e) setErr(e);
    else await onCreated(zone);
  };
  return (
    <Modal title="New zone" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-3"
      >
        <Field label="Domain name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="example.org" className={`${inputCls} w-full font-mono`} autoFocus required />
        </Field>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Creates a primary zone on the DNS primary. Cluster secondaries pick it up through the same catalog as your other zones.
        </p>
        {err ? <p className="text-sm text-rose-600 dark:text-rose-400">{err}</p> : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={secondaryBtnCls}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className="rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy ? "Creating..." : "Create zone"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RecordForm({
  zone,
  record,
  relName,
  onClose,
  onSaved,
}: {
  zone: string;
  record: DnsRecord | null;
  relName: (n: string) => string;
  onClose: () => void;
  onSaved: (status: { ok: boolean; text: string }, zoneCreated: boolean) => Promise<void>;
}) {
  const [f, setF] = useState<FormState>(() => formFromRecord(record, relName));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** Set when the API wants an answer about the reverse record before it saves. */
  const [ask, setAsk] = useState<DnsPtrRefusal | null>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    // The question was about the values as they were.
    setAsk(null);
    setF((prev) => ({ ...prev, [k]: v }));
  };
  const editing = record !== null && record.data !== null;

  /** `agreed` is the question the person has just said yes to. */
  const save = async (agreed: DnsPtrRefusal | null) => {
    setBusy(true);
    setErr(null);
    const ttl = f.ttl.trim() === "" ? undefined : Number(f.ttl);
    const data = dataFromForm(f);
    const url = `/api/dns/zones/${encodeURIComponent(zone)}/records`;
    const reverse = {
      createPtr: data.type === "A" && f.createPtr,
      replacePtr: agreed?.code === "dns_ptr_exists" ? agreed.current : [],
      createPtrZone: agreed?.code === "dns_ptr_zone_missing",
    };
    let ptr: DnsRecordWriteResult["ptr"];
    let question: DnsPtrRefusal | null = null;
    const onAnswer = (answer: unknown) => {
      ptr = (answer as DnsRecordWriteResult | null)?.ptr;
      question = ptrRefusal(answer);
    };
    const error = editing
      ? await sendJson(url, "PATCH", {
          current: { name: record.name, data: record.data },
          name: f.name.trim() || "@",
          ttl: ttl ?? record.ttl,
          comments: f.comments,
          data,
          ...reverse,
        }, onAnswer)
      : await sendJson(url, "POST", { name: f.name.trim() || "@", ttl, comments: f.comments, data, ...reverse }, onAnswer);
    setBusy(false);
    setAsk(question);
    if (question) return;
    if (error) {
      setErr(error);
      return;
    }
    await onSaved(
      writeStatus(`${editing ? "Updated" : "Added"} ${data.type} ${f.name.trim() || "@"}`, ptr),
      ptr?.createdZone ?? false,
    );
  };

  const t = f.type;
  return (
    <Modal title={editing ? `Edit ${t} record` : `Add record to ${zone}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(null);
        }}
        className="space-y-3"
      >
        <div className="grid grid-cols-[7rem_1fr] gap-3">
          <Field label="Type">
            <select
              value={t}
              disabled={editing}
              onChange={(e) => set("type", e.target.value as DnsEditableType)}
              className={`${inputCls} w-full`}
            >
              {DNS_EDITABLE_TYPES.map((ty) => (
                <option key={ty} value={ty}>
                  {ty}
                </option>
              ))}
            </select>
          </Field>
          <Field label={`Name (relative to ${zone}, @ for the zone itself)`}>
            <input
              value={f.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder={t === "SRV" ? "_sip._tcp" : "printer"}
              className={`${inputCls} w-full font-mono`}
            />
          </Field>
        </div>

        {t === "A" || t === "AAAA" ? (
          <Field label={t === "A" ? "IPv4 address" : "IPv6 address"}>
            <input
              value={f.ipAddress}
              onChange={(e) => set("ipAddress", e.target.value)}
              placeholder={t === "A" ? "10.0.10.25" : "fd00::25"}
              className={`${inputCls} w-full font-mono`}
              required
            />
          </Field>
        ) : null}

        {t === "A" ? (
          <Switch
            label="Create reverse DNS record"
            help={`Points the PTR record for this address at this name.${
              editing ? " If the address changes, the old PTR record for this name is removed." : ""
            }`}
            checked={f.createPtr}
            onChange={(on) => set("createPtr", on)}
          />
        ) : null}

        {t === "MX" || t === "SRV" ? (
          <div className="grid grid-cols-3 gap-3">
            {t === "MX" ? (
              <Field label="Preference">
                <input type="number" value={f.preference} onChange={(e) => set("preference", e.target.value)} className={`${inputCls} w-full`} required />
              </Field>
            ) : (
              <>
                <Field label="Priority">
                  <input type="number" value={f.priority} onChange={(e) => set("priority", e.target.value)} className={`${inputCls} w-full`} required />
                </Field>
                <Field label="Weight">
                  <input type="number" value={f.weight} onChange={(e) => set("weight", e.target.value)} className={`${inputCls} w-full`} required />
                </Field>
                <Field label="Port">
                  <input type="number" value={f.port} onChange={(e) => set("port", e.target.value)} className={`${inputCls} w-full`} required />
                </Field>
              </>
            )}
          </div>
        ) : null}

        {TARGET_LABEL[t] ? (
          <Field label={TARGET_LABEL[t] ?? ""}>
            <input
              value={f.target}
              onChange={(e) => set("target", e.target.value)}
              placeholder={t === "PTR" ? `printer.${zone}` : "host.example.org"}
              className={`${inputCls} w-full font-mono`}
              required
            />
          </Field>
        ) : null}

        {t === "TXT" ? (
          <>
            <Field label="Text">
              <textarea
                value={f.text}
                onChange={(e) => set("text", e.target.value)}
                rows={3}
                className={`${inputCls} w-full font-mono`}
                required
              />
            </Field>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={f.splitText} onChange={(e) => set("splitText", e.target.checked)} />
              Split lines into separate character-strings
            </label>
          </>
        ) : null}

        <div className="grid grid-cols-[7rem_1fr] gap-3">
          <Field label="TTL (seconds)">
            <input
              type="number"
              min={0}
              value={f.ttl}
              onChange={(e) => set("ttl", e.target.value)}
              className={`${inputCls} w-full`}
            />
          </Field>
          <Field label="Comment (optional)">
            <input value={f.comments} onChange={(e) => set("comments", e.target.value)} className={`${inputCls} w-full`} />
          </Field>
        </div>

        {err ? <p className="text-sm text-rose-600 dark:text-rose-400">{err}</p> : null}

        {ask ? (
          <PtrQuestion ask={ask} busy={busy} onProceed={() => void save(ask)} onBack={() => setAsk(null)} />
        ) : (
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? "Saving…" : editing ? "Save changes" : "Add record"}
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}

// ---- IPAM -> DNS sync ----

interface ManagedRow {
  id: string;
  ipamHostId: string | null;
  zone: string;
  name: string;
  type: string;
  value: string;
  ttl: number;
  state: string;
  lastError: string | null;
  lastSyncedAt: string | null;
}

const OP_CLS: Record<DnsSyncAction["op"], string> = {
  add: "text-emerald-700 dark:text-emerald-300",
  update: "text-amber-700 dark:text-amber-300",
  remove: "text-rose-700 dark:text-rose-300",
};

const TRIGGER_LABEL: Record<DnsSyncRun["trigger"], string> = {
  timer: "Timer",
  manual: "Manual",
  "ipam-scan": "IPAM scan",
  "ipam-edit": "IPAM edit",
};

const thCls = "px-3 py-2";
const tableWrap = "overflow-x-auto rounded-md border border-slate-300 dark:border-slate-800";
const theadCls = "bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400";
const sectionTitle = "mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400";

function SyncView({ canWrite }: { canWrite: boolean }) {
  const [status, setStatus] = useState<DnsSyncStatus | null>(null);
  const [plan, setPlan] = useState<DnsSyncPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [runs, setRuns] = useState<DnsSyncRun[]>([]);
  const [managed, setManaged] = useState<ManagedRow[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Set when a run stopped at the safety limit, so the operator can confirm.
  const [blocked, setBlocked] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [st, pl, rn, mg] = await Promise.all([
      getJson<DnsSyncStatus>("/api/dns/sync/status"),
      getJson<DnsSyncPlan>("/api/dns/sync/plan"),
      getJson<DnsSyncRun[]>("/api/dns/sync/runs"),
      getJson<ManagedRow[]>("/api/dns/sync/managed"),
    ]);
    if (st.ok) setStatus(st.data);
    if (pl.ok) {
      setPlan(pl.data);
      setPlanError(null);
    } else {
      setPlan(null);
      setPlanError(pl.error);
    }
    if (rn.ok) setRuns(rn.data);
    if (mg.ok) setManaged(mg.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runNow = async (force: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/dns/sync", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const body = (await r.json().catch(() => null)) as (DnsSyncRun & { message?: unknown }) | null;
      if (!r.ok) {
        setMsg({ ok: false, text: errorText(body, r.status) });
      } else if (body?.error) {
        // Stopped at the safety limit: nothing applied.
        setBlocked(body.error);
      } else if (body) {
        setBlocked(null);
        setMsg({
          ok: body.failed === 0,
          text: `Sync done: ${body.added} added, ${body.updated} updated, ${body.removed} removed${
            body.conflicts ? `, ${body.conflicts} conflicts` : ""
          }${body.failed ? `, ${body.failed} failed` : ""}.`,
        });
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const createZone = async (zone: string) => {
    const err = await sendJson("/api/dns/reverse-zones", "POST", { zone });
    setMsg(err ? { ok: false, text: err } : { ok: true, text: `Created reverse zone ${zone}.` });
    await load();
  };

  const release = async (m: ManagedRow) => {
    if (!confirm(`Release ${m.type} ${m.name}? It becomes a hand-made record, and its host will show a conflict until you rename or remove it.`)) return;
    const err = await sendJson(`/api/dns/managed/${m.id}/release`, "POST", {});
    setMsg(err ? { ok: false, text: err } : { ok: true, text: `Released ${m.name}.` });
    await load();
  };

  const last = status?.lastRun ?? null;
  const counts = plan
    ? {
        add: plan.actions.filter((a) => a.op === "add").length,
        update: plan.actions.filter((a) => a.op === "update").length,
        remove: plan.actions.filter((a) => a.op === "remove").length,
      }
    : null;

  return (
    <div className="space-y-5">
      <section className={`${cardCls} flex flex-wrap items-center justify-between gap-3`}>
        <div className="text-sm">
          <div className="font-medium">
            {status?.enabled ? "Sync is on" : "Sync is off"}
            {status?.zone ? <span className="ml-2 font-mono text-xs font-normal text-slate-500 dark:text-slate-400">{status.zone}</span> : null}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {last
              ? `Last run ${fmtTime(last.startedAt)} (${TRIGGER_LABEL[last.trigger]})${
                  last.error ? `: ${last.error}` : `: ${last.added} added, ${last.updated} updated, ${last.removed} removed`
                }`
              : "No runs yet."}
            {!status?.enabled ? " Turn it on in DNS settings once the plan below looks right." : ""}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void load()}
            title="Refresh plan"
            className="rounded-sm p-2 text-slate-500 dark:text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          {canWrite && status?.enabled ? (
            <button
              onClick={() => void runNow(false)}
              disabled={busy}
              className="rounded-md bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {busy ? "Syncing…" : "Sync now"}
            </button>
          ) : null}
        </div>
      </section>

      <StatusLine status={msg} />

      {blocked ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <p>{blocked}</p>
          {canWrite ? (
            <button
              onClick={() => {
                if (confirm("Apply the removals anyway?")) void runNow(true);
              }}
              disabled={busy}
              className="mt-2 rounded-md border border-amber-400 px-3 py-1 text-xs font-medium hover:bg-amber-100 dark:border-amber-600 dark:hover:bg-amber-900"
            >
              Apply anyway
            </button>
          ) : null}
        </div>
      ) : null}

      {planError ? <p className="text-sm text-rose-600 dark:text-rose-400">{planError}</p> : null}

      {plan ? (
        <>
          <section>
            <h2 className={sectionTitle}>Plan</h2>
            <p className="mb-2 text-sm text-slate-600 dark:text-slate-300">
              {counts && counts.add + counts.update + counts.remove === 0
                ? `Nothing to change. ${plan.unchanged} synced record${plan.unchanged === 1 ? " is" : "s are"} up to date.`
                : `${counts?.add} to add, ${counts?.update} to update, ${counts?.remove} to remove; ${plan.unchanged} already correct.`}
              {plan.ptr ? "" : " PTR records are off."}
            </p>
            {plan.blocked && !blocked ? (
              <p className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
                {plan.blocked}
              </p>
            ) : null}
            {plan.actions.length > 0 ? (
              <div className={tableWrap}>
                <table className="w-full text-left text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Change</th>
                      <th className={thCls}>Type</th>
                      <th className={thCls}>Name</th>
                      <th className={thCls}>Value</th>
                      <th className={thCls}>Why</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {plan.actions.map((a, i) => (
                      <tr key={`${a.op}|${a.zone}|${a.name}|${a.type}|${i}`}>
                        <td className={`px-3 py-1.5 text-xs font-medium capitalize ${OP_CLS[a.op]}`}>{a.op}</td>
                        <td className="px-3 py-1.5 text-xs">{a.type}</td>
                        <td className="px-3 py-1.5 font-mono text-xs">{a.name}</td>
                        <td className="px-3 py-1.5 font-mono text-xs">
                          {a.fromValue && a.fromValue !== a.value ? (
                            <>
                              <span className="text-slate-500 dark:text-slate-400 line-through">{a.fromValue}</span> {a.value}
                            </>
                          ) : (
                            a.value
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">{a.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          {plan.conflicts.length > 0 ? (
            <section>
              <h2 className={sectionTitle}>Conflicts</h2>
              <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                A hand-made record already uses these names, so the sync leaves them alone. Delete or rename the
                hand-made record, or give the host a different DNS name on its IPAM subnet page.
              </p>
              <div className={tableWrap}>
                <table className="w-full text-left text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Name</th>
                      <th className={thCls}>Wanted</th>
                      <th className={thCls}>Already there</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {plan.conflicts.map((c) => (
                      <tr key={`${c.zone}|${c.name}|${c.type}`}>
                        <td className="px-3 py-1.5 font-mono text-xs">{c.name}</td>
                        <td className="px-3 py-1.5 font-mono text-xs">
                          {c.type} {c.value}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-xs text-rose-700 dark:text-rose-300">{c.existing}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {plan.missingReverseZones.length > 0 ? (
            <section>
              <h2 className={sectionTitle}>Missing reverse zones</h2>
              <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                PTR records for these ranges are skipped until a reverse zone exists. The sync never creates zones by
                itself.
              </p>
              <ul className="space-y-1">
                {plan.missingReverseZones.map((z) => (
                  <li key={z} className="flex items-center gap-3 text-sm">
                    <span className="font-mono text-xs">{z}</span>
                    {canWrite ? (
                      <button
                        onClick={() => void createZone(z)}
                        className="rounded-md border border-slate-300 px-2 py-0.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        Create
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}

      <section>
        <h2 className={sectionTitle}>Synced records ({managed.length})</h2>
        {managed.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">None yet.</p>
        ) : (
          <div className={tableWrap}>
            <table className="w-full text-left text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Type</th>
                  <th className={thCls}>Value</th>
                  <th className={thCls}>State</th>
                  {canWrite ? <th className={`${thCls} text-right`}>Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {managed.map((m) => (
                  <tr key={m.id}>
                    <td className="px-3 py-1.5 font-mono text-xs">{m.name}</td>
                    <td className="px-3 py-1.5 text-xs">{m.type}</td>
                    <td className="px-3 py-1.5 font-mono text-xs">{m.value}</td>
                    <td className="px-3 py-1.5 text-xs" title={m.lastError ?? undefined}>
                      {m.state === "ok" ? (
                        <span className="text-emerald-700 dark:text-emerald-300">ok</span>
                      ) : (
                        <span className="text-rose-700 dark:text-rose-300">{m.lastError ?? m.state}</span>
                      )}
                    </td>
                    {canWrite ? (
                      <td className="px-3 py-1.5 text-right">
                        <button
                          onClick={() => void release(m)}
                          className="rounded-md border border-slate-300 px-2 py-0.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          Release
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className={sectionTitle}>Recent runs</h2>
        {runs.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">No runs yet.</p>
        ) : (
          <div className={tableWrap}>
            <table className="w-full text-left text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Started</th>
                  <th className={thCls}>Trigger</th>
                  <th className={`${thCls} text-right`}>Added</th>
                  <th className={`${thCls} text-right`}>Updated</th>
                  <th className={`${thCls} text-right`}>Removed</th>
                  <th className={`${thCls} text-right`}>Conflicts</th>
                  <th className={thCls}>Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">{fmtTime(r.startedAt)}</td>
                    <td className="px-3 py-1.5 text-xs">{TRIGGER_LABEL[r.trigger]}</td>
                    <td className="px-3 py-1.5 text-right text-xs tabular-nums">{r.added}</td>
                    <td className="px-3 py-1.5 text-right text-xs tabular-nums">{r.updated}</td>
                    <td className="px-3 py-1.5 text-right text-xs tabular-nums">{r.removed}</td>
                    <td className="px-3 py-1.5 text-right text-xs tabular-nums">{r.conflicts}</td>
                    <td className="px-3 py-1.5 text-xs">
                      {r.error ? (
                        <span className="text-rose-700 dark:text-rose-300">{r.error}</span>
                      ) : r.failed > 0 ? (
                        <span className="text-rose-700 dark:text-rose-300">{r.failed} failed</span>
                      ) : !r.finishedAt ? (
                        <span className="text-slate-500 dark:text-slate-400">running…</span>
                      ) : (
                        <span className="text-emerald-700 dark:text-emerald-300">ok</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
