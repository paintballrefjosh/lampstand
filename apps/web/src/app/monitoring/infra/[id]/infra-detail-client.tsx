"use client";

import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Pencil, Power, Trash2, AlertTriangle, CircleCheck, Download, KeyRound, Loader2, RefreshCw, X } from "lucide-react";
import {
  DEFAULT_INFRA_UPDATE_RUN_OPTIONS,
  HOST_CARDS,
  formatTemperature,
  temperatureUnitSymbol,
  toDisplayTemperature,
  type TemperatureUnit,
  storageIgnoreKey,
} from "@lampstand/shared";
import type {
  InfraUpdateRunOptions,
  InfraTarget,
  InfraEntity,
  InfraMetricPoint,
  MonitorIncident,
  InfraUpdateRun,
  InfraDiscoveredService,
  HostLayout,
} from "@lampstand/shared";
import { OS_META, StatusPill, Gauge, DiskForecastLine, Stat, formatBytes, formatBps, formatUptime } from "../infra-ui";
import { MetricChart, MultiSeriesChart } from "../charts";
import { useRealtimeRoom } from "@/lib/use-realtime";
import { diskBytesFrom, memBytesFrom, type Bytes, type DiskBytes } from "@/lib/infra-bytes";
import { useCanWrite } from "../../network-cisco/cisco-ui";
import { DialogFrame } from "@/components/modal";
import { MONITORING_HEALTH_REFRESH } from "../../section-tabs";
import { AcknowledgeButton } from "../../acknowledge-button";
import { useModal } from "@/components/modal";
import { usePoll } from "@/lib/use-poll";
import { RunbookCard } from "@/components/runbook-link";
import { DevicePictureCard } from "@/components/device-picture";
import { ServicesSection } from "../services/services-section";
import { HostCardGrid, type HostCardEntry } from "./host-card-grid";

const RANGES: { key: string; label: string; ms: number }[] = [
  { key: "1h", label: "1h", ms: 3_600_000 },
  { key: "6h", label: "6h", ms: 6 * 3_600_000 },
  { key: "24h", label: "24h", ms: 24 * 3_600_000 },
  { key: "7d", label: "7d", ms: 7 * 86_400_000 },
];

type Rec = Record<string, unknown>;
const num = (o: Rec | null | undefined, k: string): number | null => {
  const v = o?.[k];
  return typeof v === "number" ? v : null;
};

// Facet accessors for the extra history charts. `point.metrics` differs by
// resolution: raw samples carry nested facets (metrics.load.one,
// metrics.temperatureC, metrics.interfaces[]); rollups carry only aggregated
// scalars (metrics.loadOne.avg, metrics.temperatureC.avg, metrics.netRxBytesPerSec.avg).
/** How many software updates the host's last sample says are waiting (null when it does not say). */
function pendingUpdates(t: InfraTarget): number | null {
  const metrics = ((t.lastSample as Rec | null)?.metrics ?? null) as Rec | null;
  const n = (metrics?.updates as Rec | undefined)?.count;
  return typeof n === "number" ? n : null;
}

const metricsOf = (p: InfraMetricPoint): Rec => (p.metrics ?? {}) as Rec;

// Text for the memory and disk figures: "3.1 GB of 8.0 GB", with the mount for disk. Points from rollups are
// averages over their bucket, so they say so; points from before bytes were recorded get no text.
function bytesText(b: Bytes | null, rolled: boolean): string | null {
  if (!b) return null;
  return `${formatBytes(b.used)} of ${formatBytes(b.total)}${rolled ? " (average)" : ""}`;
}
const isRolled = (p: InfraMetricPoint): boolean => !("memory" in metricsOf(p)) && !("busiestFs" in metricsOf(p));
const memDetailOf = (p: InfraMetricPoint): string | null => bytesText(memBytesFrom(metricsOf(p)), isRolled(p));
function diskText(d: DiskBytes | null, rolled: boolean): string | null {
  const text = bytesText(d, rolled);
  return d && text ? `${d.mount ? `${d.mount}: ` : ""}${text}` : null;
}
const diskDetailOf = (p: InfraMetricPoint): string | null => diskText(diskBytesFrom(metricsOf(p)), isRolled(p));

function loadAt(p: InfraMetricPoint, which: "one" | "five" | "fifteen"): number | null {
  const m = metricsOf(p);
  const raw = m.load as Rec | undefined;
  if (raw && typeof raw[which] === "number") return raw[which] as number;
  const key = which === "one" ? "loadOne" : which === "five" ? "loadFive" : "loadFifteen";
  const roll = m[key] as Rec | undefined;
  if (roll && typeof roll.avg === "number") return roll.avg as number;
  return null;
}

function tempAt(p: InfraMetricPoint): number | null {
  const v = metricsOf(p).temperatureC;
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && typeof (v as Rec).avg === "number") return (v as Rec).avg as number;
  return null;
}

const FLOWS = {
  netRxBytesPerSec: ["interfaces", "rxBytesPerSec"],
  netTxBytesPerSec: ["interfaces", "txBytesPerSec"],
  diskReadBytesPerSec: ["disks", "readBytesPerSec"],
  diskWriteBytesPerSec: ["disks", "writeBytesPerSec"],
} as const;

/** A network or disk I/O rate over all devices: summed from a raw sample, or the average a rollup holds. */
function flowAt(p: InfraMetricPoint, key: keyof typeof FLOWS): number | null {
  const [arrKey, field] = FLOWS[key];
  const arr = metricsOf(p)[arrKey] as Array<Rec> | undefined;
  if (!Array.isArray(arr)) return num(metricsOf(p)[key] as Rec | undefined, "avg");
  let sum = 0;
  let any = false;
  for (const it of arr) {
    const v = it[field];
    if (typeof v === "number") {
      sum += v;
      any = true;
    }
  }
  return any ? sum : null;
}

export function InfraDetailClient({
  initialTarget,
  initialEntities,
  initialIncidents,
  initialUpdateRuns,
  initialHostLayout,
  temperatureUnit,
}: {
  initialTarget: InfraTarget;
  initialEntities: InfraEntity[];
  initialIncidents: MonitorIncident[];
  initialUpdateRuns: InfraUpdateRun[];
  /** How this person arranged the cards, from the same place for every host. */
  initialHostLayout: HostLayout;
  /** The site's unit (Admin > Settings > Site). Readings arrive in Celsius and are converted where shown. */
  temperatureUnit: TemperatureUnit;
}) {
  const router = useRouter();
  const [target, setTarget] = useState(initialTarget);
  const [entities, setEntities] = useState(initialEntities);
  const [incidents, setIncidents] = useState(initialIncidents);
  const [points, setPoints] = useState<InfraMetricPoint[]>([]);
  const [range, setRange] = useState("1h");
  const [err, setErr] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const meta = OS_META[target.os];
  const canWrite = useCanWrite();
  const [togglingEnabled, setTogglingEnabled] = useState(false);

  // Switches monitoring for this host on or off. Off: the host is not polled, raises no alerts and is grayed out.
  async function setMonitoringEnabled(next: boolean) {
    if (togglingEnabled) return;
    setTogglingEnabled(true);
    setErr(null);
    setTarget((t) => ({ ...t, enabled: next }));
    try {
      const r = await fetch(`/api/infra/targets/${target.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) throw new Error(`Could not ${next ? "enable" : "disable"} monitoring (${r.status})`);
      setTarget((await r.json()) as InfraTarget);
      window.dispatchEvent(new Event(MONITORING_HEALTH_REFRESH));
    } catch (e) {
      setTarget((t) => ({ ...t, enabled: !next }));
      setErr(e instanceof Error ? e.message : "Could not change monitoring");
    } finally {
      setTogglingEnabled(false);
    }
  }

  const [updateRuns, setUpdateRuns] = useState(initialUpdateRuns);
  // The "Run updates" dialog is open when this is set: the checkboxes it starts with.
  const [runDefaults, setRunDefaults] = useState<InfraUpdateRunOptions | null>(null);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const runningRun = updateRuns.find((r) => r.status === "running") ?? null;
  // A run that stopped because sudo wants a password (or refused the login): shown in a terminal-style dialog.
  const [sudoRun, setSudoRun] = useState<InfraUpdateRun | null>(null);
  const [sudoErr, setSudoErr] = useState<string | null>(null);
  // The run the sudo dialog is waiting on after a password was submitted.
  const [watchRunId, setWatchRunId] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const r = await fetch(`/api/infra/targets/${target.id}/update-runs`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (r.ok) setUpdateRuns((await r.json()) as InfraUpdateRun[]);
    } catch {
      /* transient */
    }
  }, [target.id]);

  // While a run is in progress, poll its own endpoint (not just realtime infra:
  // update, which only fires on the regular metrics-poll cadence and wouldn't
  // otherwise reflect the run finishing promptly).
  usePoll(loadRuns, 4_000, { enabled: !!runningRun, immediate: false });

  // A run this page started has ended: if it stopped on sudo, put the terminal in front of the operator.
  useEffect(() => {
    if (!watchRunId) return;
    const run = updateRuns.find((r) => r.id === watchRunId);
    if (!run || run.status === "running") return;
    setWatchRunId(null);
    if (run.status === "needs_sudo" || run.status === "sudo_denied") setSudoRun(run);
    else setSudoRun(null);
  }, [watchRunId, updateRuns]);

  const [checkingUpdates, setCheckingUpdates] = useState(false);
  async function checkForUpdates() {
    setCheckingUpdates(true);
    try {
      await fetch(`/api/infra/targets/${target.id}/poll-now`, { method: "POST", credentials: "same-origin" });
      await refreshState();
    } finally {
      setCheckingUpdates(false);
    }
  }

  // Opens the dialog with the boxes ticked as they were for the last update run on any host. Asked each time, since a
  // run elsewhere changes the answer; if it cannot be read the dialog opens with the built-in defaults.
  async function openRunModal() {
    setRunErr(null);
    let defaults = DEFAULT_INFRA_UPDATE_RUN_OPTIONS;
    try {
      const r = await fetch("/api/infra/update-run-defaults", {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) defaults = (await r.json()) as InfraUpdateRunOptions;
    } catch {
      /* the defaults will do */
    }
    setRunDefaults(defaults);
  }

  async function startRun(
    reboot: boolean,
    fullUpgrade: boolean,
    includePhased: boolean,
    cleanup: boolean,
    sudo?: { password: string; enablePasswordlessSudo: boolean },
  ) {
    setStarting(true);
    setRunErr(null);
    setSudoErr(null);
    try {
      const r = await fetch(`/api/infra/targets/${target.id}/update-run`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reboot,
          fullUpgrade,
          includePhased,
          cleanup,
          ...(sudo ? { sudoPassword: sudo.password, enablePasswordlessSudo: sudo.enablePasswordlessSudo } : {}),
        }),
      });
      if (!r.ok) {
        const b = (await r.json().catch(() => ({}))) as { message?: string };
        const msg = typeof b.message === "string" ? b.message : `Failed to start (${r.status})`;
        if (sudo) setSudoErr(msg);
        else setRunErr(msg);
        return;
      }
      const started = (await r.json().catch(() => null)) as InfraUpdateRun | null;
      if (started?.id) setWatchRunId(started.id);
      setRunDefaults(null);
      // The password is in: put the terminal away. The run's progress shows on the Updates card, and the watch
      // effect above brings the dialog back only if sudo refuses it (wrong password).
      if (sudo) setSudoRun(null);
      await loadRuns();
    } finally {
      setStarting(false);
    }
  }

  const loadSeries = useCallback(async () => {
    const r = RANGES.find((x) => x.key === range) ?? RANGES[0]!;
    const to = new Date();
    const from = new Date(to.getTime() - r.ms);
    try {
      const res = await fetch(
        `/api/infra/targets/${target.id}/metrics?entityKind=target&from=${from.toISOString()}&to=${to.toISOString()}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      if (res.ok) {
        const body = (await res.json()) as { points: InfraMetricPoint[] };
        setPoints(body.points ?? []);
      }
    } catch {
      /* transient */
    }
  }, [target.id, range]);

  useEffect(() => {
    void loadSeries();
  }, [loadSeries]);

  const tid = initialTarget.id;
  /** Pending updates as of the last read of this host; undefined until the first one. */
  const lastUpdateCount = useRef<number | null | undefined>(undefined);
  if (lastUpdateCount.current === undefined) lastUpdateCount.current = pendingUpdates(initialTarget);
  const refreshState = useCallback(async () => {
    try {
      const [t, e] = await Promise.all([
        fetch(`/api/infra/targets/${tid}`, { credentials: "same-origin", cache: "no-store" }),
        fetch(`/api/infra/targets/${tid}/entities`, { credentials: "same-origin", cache: "no-store" }),
      ]);
      if (t.ok) {
        const next = (await t.json()) as InfraTarget;
        setTarget(next);
        // The top-bar menu's "software updates waiting" notice reads this same figure. Tell it when it changes (an update
        // run finished, a check found some) instead of leaving it up to 30 s behind this page. The server reuses its
        // menu answer for 5 s, so ask once more after that.
        const waiting = pendingUpdates(next);
        if (lastUpdateCount.current !== undefined && lastUpdateCount.current !== waiting) {
          window.dispatchEvent(new Event(MONITORING_HEALTH_REFRESH));
          setTimeout(() => window.dispatchEvent(new Event(MONITORING_HEALTH_REFRESH)), 6_000);
        }
        lastUpdateCount.current = waiting;
      }
      if (e.ok) setEntities((await e.json()) as InfraEntity[]);
    } catch {
      /* transient */
    }
    void loadSeries();
  }, [tid, loadSeries]);

  const { connected } = useRealtimeRoom(
    `infra:${tid}`,
    { "infra:update": () => void refreshState() },
    () => void refreshState(),
  );

  useEffect(() => {
    if (connected) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "hidden") void refreshState();
    }, 15_000);
    return () => clearInterval(id);
  }, [connected, refreshState]);

  // Shared by every target.options field edited inline on this page (ignored
  // mounts, watched services): optimistic local update, PATCH in the
  // background, and on failure surface the error + resync from the server.
  const patchOptions = useCallback(
    async (nextOptions: Record<string, unknown>, errLabel: string) => {
      setTarget((t) => ({ ...t, options: nextOptions }));
      try {
        const r = await fetch(`/api/infra/targets/${target.id}`, {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ options: nextOptions }),
        });
        if (!r.ok) throw new Error(`Failed to save (${r.status})`);
      } catch (e) {
        setErr(e instanceof Error ? e.message : `Failed to update ${errLabel}`);
        await refreshState();
      }
    },
    [target.id, refreshState],
  );

  // The switch's displayed state reads target.options.ignoredMounts directly
  // (not the per-poll `ignored` flag on the sample, which only catches up on
  // the next poll).
  const toggleIgnoredMount = useCallback(
    (mount: string, ignore: boolean) => {
      const current = (target.options.ignoredMounts as string[] | undefined) ?? [];
      const nextIgnored = ignore ? [...new Set([...current, mount])] : current.filter((m) => m !== mount);
      void patchOptions({ ...target.options, ignoredMounts: nextIgnored }, "ignored filesystems");
    },
    [target.options, patchOptions],
  );

  const addWatchedService = useCallback(
    (name: string) => {
      const current = (target.options.watchedServices as string[] | undefined) ?? [];
      if (current.includes(name)) return;
      void patchOptions({ ...target.options, watchedServices: [...current, name] }, "watched services");
    },
    [target.options, patchOptions],
  );

  const removeWatchedService = useCallback(
    (name: string) => {
      const current = (target.options.watchedServices as string[] | undefined) ?? [];
      void patchOptions({ ...target.options, watchedServices: current.filter((n) => n !== name) }, "watched services");
    },
    [target.options, patchOptions],
  );

  async function destroy() {
    if (!confirm(`Delete target "${target.name}"? All metrics history is removed. This cannot be undone.`)) return;
    // Say what is happening until the list page takes over (the history is cleared afterwards, in the background).
    setErr(null);
    setDeleting(true);
    try {
      const r = await fetch(`/api/infra/targets/${target.id}`, { method: "DELETE", credentials: "same-origin" });
      if (r.ok) {
        router.push("/monitoring/infra");
        return;
      }
      setErr(`Delete failed (${r.status})`);
    } catch {
      setErr("Delete failed: no answer from the server. Reload to see whether the target is still there.");
    }
    setDeleting(false);
  }

  const sample = (target.lastSample ?? null) as Rec | null;
  const sampleMetrics = (sample?.metrics ?? null) as Rec | null;
  // VMs frequently either have no ACPI thermal zone at all (temperatureC
  // already null then) or a hypervisor-synthesized fake one that reports a
  // real-looking number that isn't an actual sensor reading — isVirtual
  // (systemd-detect-virt, see collectors/linux.ts) catches that second case
  // a null-check alone can't. Defaults to shown (true) until a sample
  // arrives, so the card doesn't flash away then back for a bare-metal host.
  const showTemp = sampleMetrics ? sampleMetrics.isVirtual !== true && num(sampleMetrics, "temperatureC") !== null : true;

  // The movable cards, in the order a host that was never arranged shows them (host-card-grid.tsx lays them out).
  const hypervisor = target.capabilities.includes("hypervisor");
  const cardNodes: Record<string, React.ReactNode> = {
    "gauge.cpu": (
      <div className={GAUGE_CARD}>
        <Gauge label="CPU" pct={num(sample, "cpuPct")} />
      </div>
    ),
    "gauge.memory": (
      <div className={GAUGE_CARD}>
        <Gauge label="Memory" pct={num(sample, "memPct")} detail={bytesText(memBytesFrom(sampleMetrics), false)} />
      </div>
    ),
    "gauge.disk": (
      <div className={GAUGE_CARD}>
        <Gauge label="Disk (max)" pct={num(sample, "diskPctMax")} detail={diskText(diskBytesFrom(sampleMetrics), false)} />
        <DiskForecastLine targetId={target.id} />
      </div>
    ),
    "stat.last_poll": (
      <Stat label="Last poll" value={target.lastPolledAt ? new Date(target.lastPolledAt).toLocaleTimeString() : "—"} />
    ),
    "chart.cpu": <MetricChart points={points} field="cpuPct" color="#10b981" title="CPU %" domainMax={100} />,
    "chart.memory": <MetricChart points={points} field="memPct" color="#0ea5e9" title="Memory %" domainMax={100} detail={memDetailOf} />,
    "chart.disk": <MetricChart points={points} field="diskPctMax" color="#f59e0b" title="Disk % (max)" domainMax={100} detail={diskDetailOf} />,
    ...(hypervisor
      ? {}
      : {
          "chart.load": target.capabilities.includes("load") ? (
            <MultiSeriesChart
              points={points}
              title="Load average"
              series={[
                { name: "1m", color: "#10b981", valueOf: (p) => loadAt(p, "one") },
                { name: "5m", color: "#0ea5e9", valueOf: (p) => loadAt(p, "five") },
                { name: "15m", color: "#a78bfa", valueOf: (p) => loadAt(p, "fifteen") },
              ]}
            />
          ) : null,
          "chart.temperature": showTemp ? (
            <MultiSeriesChart
              points={points}
              title="Temperature"
              format={(v) => `${Math.round(v)}${temperatureUnitSymbol(temperatureUnit)}`}
              series={[
                {
                  name: "temp",
                  color: "#f97316",
                  valueOf: (p) => {
                    const c = tempAt(p);
                    return c === null ? null : toDisplayTemperature(c, temperatureUnit);
                  },
                },
              ]}
            />
          ) : null,
          "chart.network": (
            <MultiSeriesChart
              points={points}
              title="Network throughput"
              format={(v) => formatBps(v)}
              series={[
                { name: "Rx", color: "#0ea5e9", valueOf: (p) => flowAt(p, "netRxBytesPerSec") },
                { name: "Tx", color: "#f59e0b", valueOf: (p) => flowAt(p, "netTxBytesPerSec") },
              ]}
            />
          ),
          "chart.disk_io": (
            <MultiSeriesChart
              points={points}
              title="Disk I/O"
              format={(v) => formatBps(v)}
              series={[
                { name: "read", color: "#10b981", valueOf: (p) => flowAt(p, "diskReadBytesPerSec") },
                { name: "write", color: "#ef4444", valueOf: (p) => flowAt(p, "diskWriteBytesPerSec") },
              ]}
            />
          ),
        }),
    ...(hypervisor
      ? (() => {
          const pve = proxmoxCards(entities, sampleMetrics, (target.options.ignoredMounts as string[] | undefined) ?? [], toggleIgnoredMount);
          return { quorum: pve.quorum, "pve.nodes": pve.nodes, "pve.guests": pve.guests, "pve.storage": pve.storage };
        })()
      : {
          ...linuxCards({
            metrics: sampleMetrics,
            target,
            updateRuns,
            onRunUpdates: () => void openRunModal(),
            checkingUpdates,
            onCheckForUpdates: () => void checkForUpdates(),
            onResolveSudo: (run) => setSudoRun(run),
            showTemp,
            temperatureUnit,
            onToggleIgnoredMount: toggleIgnoredMount,
            onAddWatchedService: addWatchedService,
            onRemoveWatchedService: removeWatchedService,
          }),
          containers: target.capabilities.includes("docker") ? <ContainersCard entities={entities} /> : null,
        }),
    "services.monitors": <ServicesSection targetId={target.id} canWrite={canWrite} />,
    alerts: (
      <section className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Alert history</h2>
        {incidents.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No alerts recorded.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-200 text-xs dark:divide-slate-800">
            {incidents.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2">
                {i.resolvedAt ? (
                  <CircleCheck className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {i.resolvedAt ? "Resolved" : "Open"}
                    {i.reason ? ` — ${i.reason}` : ""}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400">
                    started {new Date(i.startedAt).toLocaleString()}
                    {i.resolvedAt ? ` · resolved ${new Date(i.resolvedAt).toLocaleString()}` : ""}
                    {i.acknowledgedAt ? ` · acknowledged ${new Date(i.acknowledgedAt).toLocaleString()}` : ""}
                  </div>
                </div>
                {!i.resolvedAt && !i.acknowledgedAt ? (
                  <AcknowledgeButton
                    incidentId={i.id}
                    onAcknowledged={(at) => setIncidents((list) => list.map((x) => (x.id === i.id ? { ...x, acknowledgedAt: at } : x)))}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    ),
  };
  // Without a temperature box the three left stat boxes share the row.
  const statWidth = showTemp ? undefined : 4;
  const cardEntries: HostCardEntry[] = HOST_CARDS.flatMap((def) => {
    const node = cardNodes[def.id];
    if (!node) return [];
    return [{ id: def.id, node, ...(statWidth && def.id.startsWith("stat.") && def.id !== "stat.last_poll" ? { w: statWidth } : {}) }];
  });

  return (
    <div className="space-y-5 text-sm">
      {/* Header */}
      <header className="flex flex-wrap items-center gap-3">
        <meta.Icon className="h-6 w-6 text-brand-600 dark:text-brand-400" aria-hidden />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{target.name}</h1>
          <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
            {meta.label} · {target.host}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <StatusPill status={target.status} enabled={target.enabled} />
          {canWrite ? (
            <div
              className="flex items-center gap-2"
              title={
                target.enabled
                  ? "Monitoring is on. Switch off to stop polling this host and silence its alerts."
                  : "Monitoring is off: this host is not polled and raises no alerts."
              }
            >
              <span
                className={`text-xs font-medium ${
                  target.enabled ? "text-slate-600 dark:text-slate-300" : "text-slate-500 dark:text-slate-400"
                }`}
              >
                Monitoring
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={target.enabled}
                aria-label={`Monitoring ${target.enabled ? "enabled" : "disabled"} for ${target.name}`}
                disabled={togglingEnabled}
                onClick={() => void setMonitoringEnabled(!target.enabled)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                  target.enabled ? "bg-emerald-500" : "bg-slate-400 dark:bg-slate-600"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    target.enabled ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
          ) : null}
          <Link
            href={`/monitoring/infra/${target.id}/edit`}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
          >
            <Pencil className="h-4 w-4" aria-hidden /> Edit
          </Link>
        </div>
      </header>

      <RunbookCard pageId={target.runbookPageId} />
      <DevicePictureCard modelId={target.switchModelId} deviceName={target.name} />

      {!target.enabled ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-slate-300 bg-slate-100 px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        >
          <Power className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div>
            <div className="font-medium">Monitoring is disabled for this host</div>
            <div className="text-slate-500 dark:text-slate-400">
              It is not polled and raises no alerts, and updates cannot be run on it.
              {target.lastPolledAt ? ` What is shown below is from the last poll, ${new Date(target.lastPolledAt).toLocaleString()}.` : ""}
            </div>
          </div>
        </div>
      ) : null}

      {target.enabled && target.lastError ? (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
          {target.lastError}
        </div>
      ) : null}

      {/* Everything below is the last reading; grayed out while monitoring is off. */}
      <div className={target.enabled ? "space-y-5" : "space-y-5 grayscale"}>
      {/* The range applies to the history cards below. */}
      <div className="flex items-center gap-1">
        <span className="mr-2 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">History</span>
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => setRange(r.key)}
            className={`rounded-md px-2 py-1 text-xs ${
              range === r.key
                ? "bg-brand-600 text-white"
                : "border border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {/* Every card below can be moved, resized and hidden by the person looking (host-card-grid.tsx). */}
      <HostCardGrid entries={cardEntries} initialLayout={initialHostLayout} />
      </div>

      {deleting ? <DeletingDialog targetName={target.name} /> : null}

      {runDefaults ? (
        <RunUpdatesModal
          targetName={target.name}
          defaults={runDefaults}
          busy={starting}
          err={runErr}
          onCancel={() => setRunDefaults(null)}
          onConfirm={(reboot, fullUpgrade, includePhased, cleanup) => void startRun(reboot, fullUpgrade, includePhased, cleanup)}
        />
      ) : null}

      {sudoRun ? (
        <SudoTerminalDialog
          targetName={target.name}
          run={sudoRun}
          busy={starting || watchRunId !== null}
          err={sudoErr}
          onClose={() => {
            setSudoRun(null);
            setSudoErr(null);
          }}
          onSubmit={(password, enable) =>
            void startRun(sudoRun.rebootRequested, sudoRun.fullUpgrade, sudoRun.includePhased, sudoRun.cleanup ?? false, {
              password,
              enablePasswordlessSudo: enable,
            })
          }
        />
      ) : null}

      {/* Danger zone */}
      <section className="flex items-center justify-between rounded-md border border-rose-200 p-4 text-xs dark:border-rose-900/50">
        <div>
          <div className="text-sm font-medium text-rose-700 dark:text-rose-300">Delete target</div>
          <div className="text-rose-700 dark:text-rose-300">
            Removes the target, its credentials, and all metrics history.
          </div>
        </div>
        <button
          type="button"
          onClick={destroy}
          className="inline-flex items-center gap-1.5 rounded-md border border-rose-300 px-3 py-1.5 text-sm text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-900/30"
        >
          <Trash2 className="h-4 w-4" aria-hidden /> Delete
        </button>
      </section>
      {err ? <p className="text-rose-600 dark:text-rose-400">{err}</p> : null}
    </div>
  );
}

/** Shown while a target is being deleted. It cannot be dismissed: the request cannot be taken back. */
function DeletingDialog({ targetName }: { targetName: string }) {
  return (
    <DialogFrame
      onClose={() => undefined}
      escape={false}
      closeOnBackdrop={false}
      label={`Deleting ${targetName}`}
      testId="deleting-target"
      className="w-full max-w-sm rounded-lg border border-slate-300 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
    >
      <div role="status" className="flex items-center gap-3 text-sm">
        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-brand-600 motion-reduce:animate-none dark:text-brand-400" aria-hidden />
        <p className="min-w-0 wrap-break-word font-medium">Deleting {targetName}…</p>
      </div>
    </DialogFrame>
  );
}

/** The cards of a Linux, Mac or Windows host, keyed by card id; a card the host has nothing for is left out. */
function linuxCards({
  metrics,
  target,
  updateRuns,
  onRunUpdates,
  checkingUpdates,
  onCheckForUpdates,
  onResolveSudo,
  showTemp,
  temperatureUnit,
  onToggleIgnoredMount,
  onAddWatchedService,
  onRemoveWatchedService,
}: {
  metrics: Rec | null;
  target: InfraTarget;
  updateRuns: InfraUpdateRun[];
  onRunUpdates: () => void;
  checkingUpdates: boolean;
  onCheckForUpdates: () => void;
  onResolveSudo: (run: InfraUpdateRun) => void;
  showTemp: boolean;
  temperatureUnit: TemperatureUnit;
  onToggleIgnoredMount: (mount: string, ignore: boolean) => void;
  onAddWatchedService: (name: string) => void;
  onRemoveWatchedService: (name: string) => void;
}): Record<string, React.ReactNode> {
  const fs = (metrics?.filesystems as Array<Rec> | undefined) ?? [];
  const ifaces = (metrics?.interfaces as Array<Rec> | undefined) ?? [];
  const svc = (metrics?.services as Array<Rec> | undefined) ?? [];
  const load = (metrics?.load as Rec | undefined) ?? {};
  const updates = (metrics?.updates as Rec | undefined) ?? null;
  // The read-only check covers mac/windows too; "Run updates now" (a write)
  // is Linux-only — see infra-updater.ts.
  // A host with monitoring off is left alone: no checking and no running updates.
  const canCheck = target.capabilities.includes("updates") && target.enabled;
  const canRun = target.os === "linux" && canCheck;
  return {
    "stat.load": <Stat label="Load (1m)" value={num(load, "one") ?? "—"} />,
    "stat.uptime": <Stat label="Uptime" value={formatUptime(num(metrics, "uptimeSec"))} />,
    "stat.processes": <Stat label="Processes" value={num(metrics, "processes") ?? "—"} />,
    "stat.temperature": showTemp ? (
      <Stat
        label="Temp"
        value={num(metrics, "temperatureC") !== null ? formatTemperature(num(metrics, "temperatureC")!, temperatureUnit) : "—"}
      />
    ) : null,
    // UpdatesCard is silent when there is nothing to show and nothing to check; the grid must not hold a place for it.
    updates:
      updates || canCheck ? (
        <UpdatesCard
          updates={updates}
          canCheck={canCheck}
          canRun={canRun}
          runs={updateRuns}
          onRunUpdates={onRunUpdates}
          checking={checkingUpdates}
          onCheckForUpdates={onCheckForUpdates}
          onResolveSudo={onResolveSudo}
        />
      ) : null,
    filesystems: (
      <FilesystemsCard
        fs={fs}
        ignoredMounts={(target.options.ignoredMounts as string[] | undefined) ?? []}
        onToggleIgnore={onToggleIgnoredMount}
      />
    ),
    interfaces: <InterfacesCard ifaces={ifaces} />,
    "services.watched": target.capabilities.includes("services") ? (
      <ServicesCard
        targetId={target.id}
        watched={(target.options.watchedServices as string[] | undefined) ?? []}
        services={svc}
        onAdd={onAddWatchedService}
        onRemove={onRemoveWatchedService}
      />
    ) : null,
  };
}

/**
 * Silent (returns null) when the host neither has data nor the ability to
 * check for/run updates — most targets, unless the `updates` capability is
 * on — so staying quiet here, rather than an empty-state card, keeps the
 * common case tidy.
 */
function UpdatesCard({
  updates,
  canCheck,
  canRun,
  runs,
  onRunUpdates,
  checking,
  onCheckForUpdates,
  onResolveSudo,
}: {
  updates: Rec | null;
  canCheck: boolean;
  canRun: boolean;
  runs: InfraUpdateRun[];
  onRunUpdates: () => void;
  checking: boolean;
  onCheckForUpdates: () => void;
  onResolveSudo: (run: InfraUpdateRun) => void;
}) {
  if (!updates && !canCheck) return null;
  const count = updates ? num(updates, "count") : null;
  const securityCount = updates ? num(updates, "securityCount") : null;
  const rebootRequired = updates ? num(updates, "rebootRequired") === 1 : false;
  const packageManager = updates && typeof updates.packageManager === "string" ? updates.packageManager : null;
  const running = runs.some((r) => r.status === "running");

  const action = (
    <div className="flex shrink-0 items-center gap-1.5">
      {canCheck ? (
        <button
          type="button"
          onClick={onCheckForUpdates}
          disabled={checking}
          title="Check for updates now"
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-900"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} aria-hidden />
          {checking ? "Checking…" : "Check now"}
        </button>
      ) : null}
      {canRun ? (
        <button
          type="button"
          onClick={onRunUpdates}
          disabled={running}
          className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-60"
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Download className="h-3.5 w-3.5" aria-hidden />
          )}
          {running ? "Running…" : "Run updates"}
        </button>
      ) : null}
    </div>
  );

  return (
    <Card title="OS updates" action={action}>
      {!updates ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">No data yet.</p>
      ) : count === null ? (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Couldn&apos;t determine — check the package manager is reachable over SSH.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            {count > 0 ? (
              <Download className="h-4 w-4 shrink-0 text-blue-700 dark:text-blue-300" aria-hidden />
            ) : (
              <CircleCheck className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
            )}
            <span className={`text-sm font-medium ${count > 0 ? "text-blue-800 dark:text-blue-300" : ""}`}>
              {count === 0 ? "Up to date" : `${count} update${count === 1 ? "" : "s"} available`}
            </span>
          </div>
          {securityCount !== null && securityCount > 0 ? (
            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
              {securityCount} security
            </span>
          ) : null}
          {rebootRequired ? (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
              Reboot required
            </span>
          ) : null}
          {packageManager ? (
            <span className="ml-auto text-[11px] text-slate-500 dark:text-slate-400">via {packageManager}</span>
          ) : null}
        </div>
      )}
      {canRun && (runs[0]?.status === "needs_sudo" || runs[0]?.status === "sudo_denied") ? (
        <SudoBanner run={runs[0]} onOpen={() => onResolveSudo(runs[0]!)} />
      ) : null}
      {runs.length ? <UpdateRunHistory runs={runs} /> : null}
    </Card>
  );
}

/** Last few "run updates" attempts — status, when, reboot outcome, expandable log. */
function UpdateRunHistory({ runs }: { runs: InfraUpdateRun[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <ul className="mt-3 space-y-1 border-t border-slate-200 pt-2 dark:border-slate-800">
      {runs.slice(0, 5).map((r) => {
        const isOpen = openId === r.id;
        const hasLog = Boolean(r.output || r.error);
        return (
          <li key={r.id} className="text-xs">
            <button
              type="button"
              onClick={() => hasLog && setOpenId(isOpen ? null : r.id)}
              className={`flex w-full items-center gap-2 rounded px-1 py-1 text-left ${
                hasLog ? "hover:bg-slate-50 dark:hover:bg-slate-900" : "cursor-default"
              }`}
            >
              <RunStatusIcon status={r.status} />
              <span className="text-slate-600 dark:text-slate-400">
                {new Date(r.startedAt).toLocaleString()}
                {r.triggeredByName ? ` · ${r.triggeredByName}` : ""}
              </span>
              {r.packageManager ? (
                <span className="text-slate-500 dark:text-slate-400">via {r.packageManager}</span>
              ) : null}
              {r.fullUpgrade ? (
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  full upgrade
                </span>
              ) : null}
              {r.includePhased ? (
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  incl. phased
                </span>
              ) : null}
              {r.cleanup ? (
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  cleanup
                </span>
              ) : null}
              {r.rebootTriggered ? (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                  rebooted
                </span>
              ) : null}
              <span className="ml-auto capitalize text-slate-500 dark:text-slate-400">
                {r.status.replace("_", " ")}
              </span>
            </button>
            {isOpen ? (
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-slate-950 p-2 text-[11px] text-slate-100">
                {r.error ? `${r.error}\n\n` : ""}
                {r.output ?? ""}
              </pre>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function RunStatusIcon({ status }: { status: InfraUpdateRun["status"] }) {
  if (status === "needs_sudo") return <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />;
  if (status === "running") return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-600 dark:text-brand-400" aria-hidden />;
  if (status === "success") return <CircleCheck className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />;
  return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />;
}

/** The newest run stopped on sudo: say so where it can't be missed, with a way back into the terminal. */
function SudoBanner({ run, onOpen }: { run: InfraUpdateRun; onOpen: () => void }) {
  const denied = run.status === "sudo_denied";
  return (
    <div
      role="alert"
      className={`mt-3 flex items-start gap-2 rounded-md border p-2.5 text-xs ${
        denied
          ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
          : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
      }`}
    >
      {denied ? (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      ) : (
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      )}
      <div className="min-w-0 flex-1">
        <div className="font-medium">{denied ? "sudo refused this login" : "Updates are waiting for a sudo password"}</div>
        <div className="mt-0.5 opacity-90">{run.error}</div>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 rounded-md border border-current px-2 py-1 font-medium hover:bg-black/5 dark:hover:bg-white/10"
      >
        {denied ? "Details" : "Enter password"}
      </button>
    </div>
  );
}

/**
 * Shown when a run stopped before changing anything because sudo wanted a password (or refused the login).
 * Laid out as the terminal session the run had: the command, what sudo answered, and a masked prompt. The
 * password goes to the host for this run only; "enable passwordless sudo" also leaves a sudoers rule behind.
 */
function SudoTerminalDialog({
  targetName,
  run,
  busy,
  err,
  onClose,
  onSubmit,
}: {
  targetName: string;
  run: InfraUpdateRun;
  busy: boolean;
  err: string | null;
  onClose: () => void;
  onSubmit: (password: string, enablePasswordlessSudo: boolean) => void;
}) {
  const denied = run.status === "sudo_denied";
  const [password, setPassword] = useState("");
  const user = /"([^"]+)"/.exec(run.error ?? "")?.[1] ?? "the login";
  const submit = (enable: boolean) => {
    if (password && !busy) onSubmit(password, enable);
  };
  const panelRef = useModal<HTMLDivElement>(() => {
    if (!busy) onClose();
  });
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`sudo on ${targetName}`}
        className="w-full max-w-xl overflow-hidden rounded-lg border border-slate-700 bg-slate-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
            {denied ? (
              <AlertTriangle className="h-4 w-4 text-rose-400" aria-hidden />
            ) : (
              <KeyRound className="h-4 w-4 text-amber-400" aria-hidden />
            )}
            {denied ? "sudo refused this login" : "sudo needs a password"}
            <span className="font-normal text-slate-400">on {targetName}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="rounded-sm p-1 text-slate-400 hover:bg-slate-800 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="space-y-3 p-4 font-mono text-[12px] leading-relaxed text-slate-200">
          <div>
            <span className="text-emerald-400">{user}@{targetName}</span>
            <span className="text-slate-400">:~$</span> sudo -v
          </div>
          <pre className="whitespace-pre-wrap wrap-break-word text-amber-200">{run.output || "sudo: a password is required"}</pre>

          {denied ? (
            <div className="rounded-sm border border-rose-800 bg-rose-950/50 p-3 font-sans text-[13px] text-rose-100">
              <div className="font-semibold">No update was run.</div>
              <p className="mt-1">{run.error}</p>
              <p className="mt-2 text-rose-200/80">
                Once the login can use sudo, press Run updates again; if you then pick passwordless sudo it will be
                set up for you.
              </p>
            </div>
          ) : (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submit(false);
                }}
                className="flex items-center gap-2"
              >
                <label htmlFor="sudo-password" className="shrink-0 text-slate-400">
                  [sudo] password for {user}:
                </label>
                <input
                  id="sudo-password"
                  type="password"
                  autoComplete="off"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                  className="min-w-0 flex-1 border-0 border-b border-slate-600 bg-transparent px-1 py-0.5 text-slate-100 caret-emerald-400 outline-hidden focus:border-emerald-400 disabled:opacity-50"
                />
              </form>
              {err ? (
                <p className="font-sans text-[12px] text-rose-300">{err}</p>
              ) : run.error ? (
                <p className="font-sans text-[12px] text-amber-200">{run.error}</p>
              ) : null}
              <p className="font-sans text-[12px] text-slate-400">
                The password is sent to {targetName} over SSH for this run and is not stored. Enabling passwordless sudo
                writes <code className="text-slate-300">{user} ALL=(ALL) NOPASSWD: ALL</code> to a file in{" "}
                <code className="text-slate-300">/etc/sudoers.d/</code>; delete that file to undo it.
              </p>
            </>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 bg-slate-900 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {denied ? "Close" : "Cancel"}
          </button>
          {denied ? null : (
            <>
              <button
                type="button"
                onClick={() => submit(false)}
                disabled={busy || !password}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-500 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                Run updates once
              </button>
              <button
                type="button"
                onClick={() => submit(true)}
                disabled={busy || !password}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
                Enable passwordless sudo and run
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RunUpdatesModal({
  targetName,
  defaults,
  busy,
  err,
  onCancel,
  onConfirm,
}: {
  targetName: string;
  defaults: InfraUpdateRunOptions;
  busy: boolean;
  err: string | null;
  onCancel: () => void;
  onConfirm: (reboot: boolean, fullUpgrade: boolean, includePhased: boolean, cleanup: boolean) => void;
}) {
  const [reboot, setReboot] = useState(defaults.reboot);
  const [fullUpgrade, setFullUpgrade] = useState(defaults.fullUpgrade);
  const [includePhased, setIncludePhased] = useState(defaults.includePhased);
  const [cleanup, setCleanup] = useState(defaults.cleanup);
  const panelRef = useModal<HTMLDivElement>(() => {
    if (!busy) onCancel();
  });
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={() => !busy && onCancel()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-updates-title"
        className="w-full max-w-md rounded-lg border border-slate-300 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 id="run-updates-title" className="text-base font-semibold">Run updates on {targetName}?</h2>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-sm p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          This installs the host&apos;s pending package updates over SSH. It can take several minutes and touches a
          live host — make sure that&apos;s expected right now. The boxes start as they were for the last update run
          on any host.
        </p>
        <label className="mt-4 flex items-start gap-2 rounded-md border border-slate-200 p-2.5 text-sm dark:border-slate-800">
          <input
            type="checkbox"
            checked={reboot}
            onChange={(e) => setReboot(e.target.checked)}
            disabled={busy}
            className="mt-0.5 h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 dark:border-slate-700 dark:bg-slate-900"
          />
          <span>
            <span className="block font-medium">Reboot after updating, if required</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              Only reboots if the host still flags one as needed once the upgrade finishes (e.g. a kernel update).
              Leave unchecked to apply updates without ever rebooting.
            </span>
          </span>
        </label>
        <label className="mt-2 flex items-start gap-2 rounded-md border border-slate-200 p-2.5 text-sm dark:border-slate-800">
          <input
            type="checkbox"
            checked={fullUpgrade}
            onChange={(e) => setFullUpgrade(e.target.checked)}
            disabled={busy}
            className="mt-0.5 h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 dark:border-slate-700 dark:bg-slate-900"
          />
          <span>
            <span className="block font-medium">Full upgrade (apt only)</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              Plain upgrade never removes a package, so kernel/dependency-driven updates often show as
              &quot;kept back&quot; forever. This pulls those in too — it can add or remove packages as a side
              effect of resolving dependencies.
            </span>
          </span>
        </label>
        <label className="mt-2 flex items-start gap-2 rounded-md border border-slate-200 p-2.5 text-sm dark:border-slate-800">
          <input
            type="checkbox"
            checked={includePhased}
            onChange={(e) => setIncludePhased(e.target.checked)}
            disabled={busy}
            className="mt-0.5 h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 dark:border-slate-700 dark:bg-slate-900"
          />
          <span>
            <span className="block font-medium">Include phased updates (apt only)</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              Ubuntu/Debian stage some package versions out to a percentage of machines at a time to catch
              regressions early, and apt correctly defers those (&quot;deferred due to phasing&quot;) until your
              turn comes up. This installs them right away instead of waiting.
            </span>
          </span>
        </label>
        <label className="mt-2 flex items-start gap-2 rounded-md border border-slate-200 p-2.5 text-sm dark:border-slate-800">
          <input
            type="checkbox"
            checked={cleanup}
            onChange={(e) => setCleanup(e.target.checked)}
            disabled={busy}
            className="mt-0.5 h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 dark:border-slate-700 dark:bg-slate-900"
          />
          <span>
            <span className="block font-medium">Remove unused packages afterwards</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              Runs <span className="font-mono">apt autoremove -y</span> (or the dnf/yum equivalent) once the upgrade has
              succeeded, clearing old kernels and dependencies nothing needs any more. It deletes software, so
              leave it off if something on the host relies on a package that was only ever installed as a dependency.
            </span>
          </span>
        </label>
        {err ? <p className="mt-3 text-xs text-rose-600 dark:text-rose-400">{err}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-900"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(reboot, fullUpgrade, includePhased, cleanup)}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {busy ? "Starting…" : "Run updates"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

interface DiskRow {
  /** The name in `ignoredMounts`. */
  key: string;
  label: string;
  usedBytes: number | null;
  totalBytes: number | null;
  pct: number | null;
}

/** Used / total, a gauge and the alerting switch, for filesystems and Proxmox storage pools. */
function DiskTable({ rows, ignoredKeys, onToggleIgnore }: { rows: DiskRow[]; ignoredKeys: string[]; onToggleIgnore: (key: string, ignore: boolean) => void }) {
  const canWrite = useCanWrite();
  return (
    <table className="w-full table-fixed text-xs">
      <colgroup>
        <col />
        <col className="w-32" />
        <col className="w-28" />
        <col className="w-16" />
      </colgroup>
      <tbody>
        {rows.map((r) => {
          // Source of truth is the persisted config, not the per-poll `ignored`
          // flag on the sample (which only reflects it after the next poll).
          const ignored = ignoredKeys.includes(r.key);
          return (
            <tr key={r.key} className={`border-t border-slate-100 dark:border-slate-800 ${ignored ? "italic text-slate-600 dark:text-slate-400" : ""}`}>
              <td className="truncate py-1.5 pr-2 font-mono" title={r.label}>
                {r.label}
              </td>
              <td className="py-1.5 text-right text-slate-500 dark:text-slate-400">
                {formatBytes(r.usedBytes)} / {formatBytes(r.totalBytes)}
              </td>
              <td className="py-1.5 pl-3">
                <Gauge label="" pct={r.pct} />
              </td>
              <td className="py-1.5 pl-2 text-right">
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => onToggleIgnore(r.key, !ignored)}
                    role="switch"
                    aria-checked={!ignored}
                    aria-label={`Alert on ${r.label}`}
                    title={
                      ignored
                        ? `${r.label} is excluded from disk alerting/reporting — click to re-include`
                        : `${r.label} counts toward disk alerting/reporting — click to ignore`
                    }
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                      ignored ? "bg-slate-300 dark:bg-slate-700" : "bg-emerald-500"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
                        ignored ? "translate-x-0.5" : "translate-x-3.5"
                      }`}
                    />
                  </button>
                ) : ignored ? (
                  <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Ignored</span>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Filesystems, fullest first, capped with an expand toggle — same treatment as
 * the interfaces card, since hosts with many mounts (bind mounts, snaps, ZFS
 * datasets) otherwise make this list run long.
 */
const FS_VISIBLE = 5;

function FilesystemsCard({
  fs,
  ignoredMounts,
  onToggleIgnore,
}: {
  fs: Rec[];
  ignoredMounts: string[];
  onToggleIgnore: (mount: string, ignore: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const sorted = [...fs].sort((a, b) => (num(b, "pct") ?? 0) - (num(a, "pct") ?? 0));
  const hidden = Math.max(0, sorted.length - FS_VISIBLE);
  const shown = expanded ? sorted : sorted.slice(0, FS_VISIBLE);
  return (
    <Card title={`Filesystems${fs.length ? ` (${fs.length})` : ""}`}>
      {fs.length === 0 ? (
        <Empty />
      ) : (
        <>
          <DiskTable
            rows={shown.map((f) => {
              const mount = String(f.mount);
              return { key: mount, label: mount, usedBytes: num(f, "usedBytes"), totalBytes: num(f, "sizeBytes"), pct: num(f, "pct") };
            })}
            ignoredKeys={ignoredMounts}
            onToggleIgnore={onToggleIgnore}
          />
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-2 text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
            >
              {expanded ? "Show fewer" : `Show all ${sorted.length} filesystems`}
            </button>
          ) : null}
        </>
      )}
    </Card>
  );
}

/**
 * Watched systemd units / Windows services for this target, named by the
 * operator. `watched` (from target.options.watchedServices) is the source of
 * truth for which rows exist; `services` (the last poll's sample) only
 * supplies each row's live status — a name just added shows "pending" until
 * the next poll. Rows can be added either by typing an exact name or via
 * "Discover" (a live SSH probe listing everything on the host to pick from).
 */
function ServicesCard({
  targetId,
  watched,
  services,
  onAdd,
  onRemove,
}: {
  targetId: string;
  watched: string[];
  services: Rec[];
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const canWrite = useCanWrite();
  const [draft, setDraft] = useState("");
  const [discovered, setDiscovered] = useState<InfraDiscoveredService[] | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverErr, setDiscoverErr] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const byName = new Map(services.map((s) => [String(s.name), s]));

  function submit(e: FormEvent) {
    e.preventDefault();
    const name = draft.trim();
    if (name) onAdd(name);
    setDraft("");
  }

  async function discover() {
    setDiscovering(true);
    setDiscoverErr(null);
    try {
      const r = await fetch(`/api/infra/targets/${targetId}/discover-services`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (!r.ok) {
        const b = (await r.json().catch(() => ({}))) as { message?: string | string[] };
        setDiscoverErr(Array.isArray(b.message) ? b.message.join(", ") : (b.message ?? `Failed (${r.status})`));
        return;
      }
      const body = (await r.json()) as InfraDiscoveredService[];
      setDiscovered(body.sort((a, b) => a.name.localeCompare(b.name)));
    } catch {
      setDiscoverErr("Failed to reach host");
    } finally {
      setDiscovering(false);
    }
  }

  const filtered = (discovered ?? []).filter((s) => s.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <Card title={`Services${watched.length ? ` (${watched.length})` : ""}`}>
      {watched.length === 0 ? (
        <Empty />
      ) : (
        <table className="w-full table-fixed text-xs">
          <colgroup>
            <col />
            <col className="w-24" />
            <col className="w-8" />
          </colgroup>
          <tbody>
            {watched.map((name) => {
              const row = byName.get(name);
              const active = row?.active === true;
              const status = row ? String(row.status) : "pending";
              return (
                <tr key={name} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="truncate py-1.5 pr-2 font-mono" title={name}>
                    {name}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                        active
                          ? "text-emerald-700 dark:text-emerald-400"
                          : row
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          active ? "bg-emerald-500" : row ? "bg-rose-500" : "bg-slate-400"
                        }`}
                      />
                      {status}
                    </span>
                  </td>
                  <td className="py-1.5 text-right">
                    {canWrite ? (
                      <button
                        type="button"
                        onClick={() => onRemove(name)}
                        title={`Stop watching ${name}`}
                        className="text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {canWrite ? (
        <div className="mt-2 space-y-2">
          <form onSubmit={submit} className="flex gap-1.5">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Service name (e.g. nginx)"
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
            <button
              type="submit"
              className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
            >
              Add
            </button>
          </form>
          <button
            type="button"
            onClick={() => void discover()}
            disabled={discovering}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-600 hover:underline disabled:opacity-60 dark:text-brand-400"
          >
            {discovering ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {discovering ? "Reading services from host…" : discovered ? "Refresh from host" : "Discover services on this host"}
          </button>
          {discoverErr ? <p className="text-[11px] text-rose-600 dark:text-rose-400">{discoverErr}</p> : null}
          {discovered ? (
            discovered.length === 0 ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Host reported no services.</p>
            ) : (
              <div className="rounded-md border border-slate-200 dark:border-slate-800">
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={`Filter ${discovered.length} services…`}
                  className="w-full border-b border-slate-200 bg-transparent px-2 py-1 text-xs dark:border-slate-800"
                />
                <div className="max-h-48 overflow-y-auto">
                  {filtered.length === 0 ? (
                    <p className="px-2 py-1.5 text-[11px] text-slate-500 dark:text-slate-400">No matches.</p>
                  ) : (
                    filtered.map((s) => {
                      const already = watched.includes(s.name);
                      return (
                        <div
                          key={s.name}
                          className="flex items-center justify-between gap-2 border-t border-slate-100 px-2 py-1 text-xs first:border-t-0 dark:border-slate-800"
                        >
                          <span className="truncate font-mono" title={s.name}>
                            {s.name}
                          </span>
                          <span
                            className={`shrink-0 text-[10px] ${
                              s.active ? "text-emerald-700 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400"
                            }`}
                          >
                            {s.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => onAdd(s.name)}
                            disabled={already}
                            className="shrink-0 rounded-sm border border-slate-300 px-1.5 py-0.5 text-[10px] font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-900"
                          >
                            {already ? "Added" : "Add"}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Network interfaces, busiest first, capped to a handful with an expand toggle.
 * Docker/bridged hosts surface dozens of virtual (veth / bridge) interfaces,
 * which otherwise make this card taller than everything else on the page.
 */
const IFACE_VISIBLE = 5;

function InterfacesCard({ ifaces }: { ifaces: Rec[] }) {
  const [expanded, setExpanded] = useState(false);
  // Sort by throughput (rx+tx per sec) so the interfaces that matter lead.
  const sorted = [...ifaces].sort(
    (a, b) =>
      ((num(b, "rxBytesPerSec") ?? 0) + (num(b, "txBytesPerSec") ?? 0)) -
      ((num(a, "rxBytesPerSec") ?? 0) + (num(a, "txBytesPerSec") ?? 0)),
  );
  const hidden = Math.max(0, sorted.length - IFACE_VISIBLE);
  const shown = expanded ? sorted : sorted.slice(0, IFACE_VISIBLE);
  return (
    <Card title={`Network interfaces${ifaces.length ? ` (${ifaces.length})` : ""}`}>
      {ifaces.length === 0 ? (
        <Empty />
      ) : (
        <>
          <table className="w-full table-fixed text-xs">
            <colgroup>
              <col />
              <col className="w-24" />
              <col className="w-24" />
            </colgroup>
            <thead>
              <tr className="text-left text-slate-500 dark:text-slate-400">
                <th className="py-1 font-medium">Interface</th>
                <th className="py-1 text-right font-medium">↓ Rx</th>
                <th className="py-1 text-right font-medium">↑ Tx</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((n, i) => (
                <tr key={i} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="truncate py-1.5 pr-2 font-mono">{String(n.iface)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBps(num(n, "rxBytesPerSec"))}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBps(num(n, "txBytesPerSec"))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hidden > 0 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-2 text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
            >
              {expanded ? "Show fewer" : `Show all ${sorted.length} interfaces`}
            </button>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** A gauge with no line of bytes is as tall as one with it (3 rows of the card grid, like the stat boxes beside them). */
const GAUGE_CARD = "min-h-21 rounded-md border border-slate-300 p-3 dark:border-slate-800";

/** Entities of one kind: those there now, and those that disappeared without a same-named replacement. */
function splitEntities(entities: InfraEntity[], kind: InfraEntity["entityKind"]) {
  const key = (e: InfraEntity) => JSON.stringify([e.groupKey, e.name]);
  const ofKind = entities.filter((e) => e.entityKind === kind);
  const present = ofKind.filter((e) => e.present);
  const here = new Set(present.map(key));
  const gone = new Map<string, InfraEntity>();
  for (const e of ofKind) {
    if (e.present || here.has(key(e))) continue;
    const seen = gone.get(key(e));
    if (!seen || seen.lastSeenAt < e.lastSeenAt) gone.set(key(e), e);
  }
  return { present, gone: [...gone.values()] };
}

function GoneList({ gone }: { gone: InfraEntity[] }) {
  if (gone.length === 0) return null;
  return (
    <details className="mt-3 text-xs text-slate-500 dark:text-slate-400">
      <summary className="cursor-pointer">Gone in the last 24 hours ({gone.length})</summary>
      <ul className="mt-1 space-y-1">
        {gone.map((e) => (
          <li key={e.id} className="flex justify-between gap-2">
            <span className="truncate">{e.groupKey ? `${e.groupKey} / ${e.name}` : e.name}</span>
            <span className="shrink-0" suppressHydrationWarning>
              last seen {new Date(e.lastSeenAt).toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ContainersCard({ entities }: { entities: InfraEntity[] }) {
  const { present: containers, gone } = splitEntities(entities, "container");
  // Group by compose project (groupKey); ungrouped last.
  const groups = new Map<string, InfraEntity[]>();
  for (const c of containers) {
    const key = c.groupKey ?? "(standalone)";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  return (
    <Card title={`Containers (${containers.length})`}>
      {containers.length === 0 ? (
        <Empty />
      ) : (
        // One fixed-layout table so every compose group shares the same column
        // widths; projects are section-header rows rather than separate tables
        // (which each sized their columns independently and never lined up).
        <table className="w-full table-fixed text-xs">
          <colgroup>
            <col />
            <col className="w-28" />
            <col className="w-16" />
            <col className="w-24" />
          </colgroup>
          <thead>
            <tr className="text-left text-slate-500 dark:text-slate-400">
              <th className="py-1 font-medium">Container</th>
              <th className="py-1 font-medium">State</th>
              <th className="py-1 text-right font-medium">CPU</th>
              <th className="py-1 text-right font-medium">Memory</th>
            </tr>
          </thead>
          <tbody>
            {[...groups.entries()].map(([project, list]) => (
              <Fragment key={project}>
                <tr>
                  <td colSpan={4} className="pt-3 pb-0.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {project}
                  </td>
                </tr>
                {list.map((c) => (
                  <tr key={c.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5 pr-2">
                      <div className="truncate font-medium">{c.name}</div>
                      <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {String(c.state.image ?? "")}
                      </div>
                    </td>
                    <td className="py-1.5">
                      <ContainerState status={c.status} health={c.health} />
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {num(c.state, "cpuPct") !== null ? `${num(c.state, "cpuPct")}%` : "—"}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {formatBytes(num(c.state, "memUsedBytes"))}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      <GoneList gone={gone} />
    </Card>
  );
}

/** The Proxmox cards: nodes, guests, storage pools and (for a cluster) whether it has quorum. */
function proxmoxCards(
  entities: InfraEntity[],
  metrics: Rec | null,
  ignoredMounts: string[],
  onToggleIgnore: (key: string, ignore: boolean) => void,
): Record<"quorum" | "nodes" | "guests" | "storage", React.ReactNode> {
  const { present: nodes, gone: goneNodes } = splitEntities(entities, "node");
  const { present: guests, gone: goneGuests } = splitEntities(entities, "guest");
  const { present: storage, gone: goneStorage } = splitEntities(entities, "storage");
  const quorate = (metrics?.quorate as boolean | null | undefined) ?? null;
  // A cluster lists the same pool name once per node, so say which.
  const severalNodes = new Set(storage.map((s) => s.groupKey)).size > 1;
  const pools = [...storage]
    .sort((a, b) => (num(b.state, "usedPct") ?? 0) - (num(a.state, "usedPct") ?? 0))
    .map((s) => ({
      key: storageIgnoreKey(s.groupKey, s.name),
      label: severalNodes ? storageIgnoreKey(s.groupKey, s.name) : s.name,
      usedBytes: num(s.state, "usedBytes"),
      totalBytes: num(s.state, "totalBytes"),
      pct: num(s.state, "usedPct"),
    }));
  return {
    quorum:
      quorate !== null ? (
        <div className="rounded-md border border-slate-300 p-3 text-xs dark:border-slate-800">
          Cluster quorum:{" "}
          <span className={quorate ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
            {quorate ? "quorate" : "no quorum"}
          </span>
        </div>
      ) : null,
    nodes: (
        <Card title={`Nodes (${nodes.length})`}>
          {nodes.length === 0 ? (
            <Empty />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 dark:text-slate-400">
                  <th className="py-1 font-medium">Node</th>
                  <th className="py-1 text-right font-medium">CPU</th>
                  <th className="py-1 text-right font-medium">Mem</th>
                  <th className="py-1 text-right font-medium">Uptime</th>
                </tr>
              </thead>
              <tbody>
                {nodes.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5 font-medium">{n.name}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtPct(num(n.state, "cpuPct"))}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtPct(num(n.state, "memPct"))}</td>
                    <td className="py-1.5 text-right">{formatUptime(num(n.state, "uptimeSec"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <GoneList gone={goneNodes} />
        </Card>
    ),
    guests: (
        <Card title={`Guests (${guests.length})`}>
          {guests.length === 0 ? (
            <Empty />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 dark:text-slate-400">
                  <th className="py-1 font-medium">Guest</th>
                  <th className="py-1 font-medium">Type</th>
                  <th className="py-1 font-medium">Status</th>
                  <th className="py-1 text-right font-medium">CPU</th>
                </tr>
              </thead>
              <tbody>
                {guests.map((g) => (
                  <tr key={g.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5 font-medium">{g.name}</td>
                    <td className="py-1.5 uppercase text-slate-500 dark:text-slate-400">{String(g.state.guestType ?? "")}</td>
                    <td className="py-1.5">
                      <ContainerState status={g.status} health={null} />
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {g.status === "running" ? fmtPct(num(g.state, "cpuPct")) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <GoneList gone={goneGuests} />
        </Card>
    ),
    storage:
      storage.length > 0 || goneStorage.length > 0 ? (
        <Card title="Storage pools">
          <DiskTable rows={pools} ignoredKeys={ignoredMounts} onToggleIgnore={onToggleIgnore} />
          <GoneList gone={goneStorage} />
        </Card>
      ) : null,
  };
}

function ContainerState({ status, health }: { status: string; health: string | null }) {
  const down = status !== "running";
  const bad = health === "unhealthy";
  const cls = bad
    ? "text-rose-600 dark:text-rose-400"
    : down
      ? "text-slate-500 dark:text-slate-400"
      : "text-emerald-700 dark:text-emerald-400";
  return (
    <span className={cls}>
      {status}
      {health ? ` · ${health}` : ""}
    </span>
  );
}

function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-md border border-slate-300 p-4 dark:border-slate-800">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty() {
  return <p className="text-xs text-slate-500 dark:text-slate-400">No data yet.</p>;
}

function fmtPct(v: number | null): string {
  return v === null ? "—" : `${Math.round(v)}%`;
}
