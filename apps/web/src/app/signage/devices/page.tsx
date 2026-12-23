"use client";

import { Suspense, useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Cpu, Radar, ScanEye, Trash2 } from "lucide-react";
import { FORGET_FAILED_PREFIX, isLikelyPi, type SignageDevice, type SignageDiscoverySubnet, type SignageFoundPi, type SignageIdentifyResult, type SignageScreen } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { DialogFrame } from "@/components/modal";
import { Modal } from "../../monitoring/network-cisco/cisco-ui";
import { PiTime, ErrorLine, Forbidden, Label, ProblemBadges, ago, btnCls, dangerCls, inputCls, primaryCls, useSignageJson } from "../signage-ui";
import { SetupModal, ShowCodeModal } from "./devices-ui";

/** How long the finder says what turned up before it closes, and how long the new rows then stay highlighted. */
const ARRIVED_MS = 2500;
const FLASH_MS = 6000;

export default function SignageDevicesPage() {
  return (
    <Suspense fallback={null}>
      <DevicesInner />
    </Suspense>
  );
}

function DevicesInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [devices, setDevices] = useState<SignageDevice[] | null>(null);
  const [found, setFound] = useState<SignageFoundPi[] | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const screens = useSignageJson<SignageScreen[]>("screens");
  const [setupFor, setSetupFor] = useState<SignageFoundPi | null>(null);
  const [codeFor, setCodeFor] = useState<SignageFoundPi | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [identify, setIdentify] = useState<SignageIdentifyResult | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  // The "Find Pis" window. "?find=1" opens it (the Screens page's button).
  const [finderOpen, setFinderOpen] = useState(params.get("find") === "1");
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const load = useCallback(async () => {
    const [d, f] = await Promise.all([
      fetch("/api/signage/devices", { credentials: "same-origin", cache: "no-store" }).catch(() => null),
      fetch("/api/signage/discovery/found", { credentials: "same-origin", cache: "no-store" }).catch(() => null),
    ]);
    if (d?.status === 403) return setForbidden(true);
    if (d?.ok) setDevices((await d.json()) as SignageDevice[]);
    if (f?.ok) setFound((await f.json()) as SignageFoundPi[]);
  }, []);
  usePoll(load, 15_000);

  const all = devices ?? [];
  // Only hosts that look like Pis are listed with the devices; other SSH hosts (a router, a VM) wait in a collapsed section.
  const unadopted = (found ?? []).filter((f) => !f.knownDeviceId && (showDismissed || !f.dismissed));
  const waiting = unadopted.filter((f) => isLikelyPi(f.evidence));
  const others = unadopted.filter((f) => !isLikelyPi(f.evidence));
  const anyDismissed = (found ?? []).some((f) => !f.knownDeviceId && f.dismissed);

  function closeFinder() {
    setFinderOpen(false);
    if (params.get("find")) router.replace("/signage/devices", { scroll: false });
  }

  async function arrived(ids: string[]) {
    await load();
    closeFinder();
    setFlash(new Set(ids));
    setMsg(`${ids.length} new Pi${ids.length === 1 ? "" : "s"} found, highlighted in the list.`);
  }

  useEffect(() => {
    if (!flash.size) return;
    // After the window has closed and handed focus back to its button.
    const scroll = setTimeout(() => document.querySelector("[data-flash]")?.scrollIntoView({ block: "center" }), 50);
    const stop = setTimeout(() => setFlash(new Set()), FLASH_MS);
    return () => {
      clearTimeout(scroll);
      clearTimeout(stop);
    };
  }, [flash]);

  async function runIdentify(allDevices: boolean) {
    setErr(null);
    try {
      const r = await sendJson<SignageIdentifyResult>("/api/signage/identify", "POST", allDevices ? { all: true } : { deviceIds: [...selected] });
      setIdentify(r);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function hideCodes() {
    try {
      const r = await sendJson<{ hidden: number }>("/api/signage/identify/off", "POST");
      setIdentify(null);
      setMsg(`Codes hidden on ${r.hidden} screen${r.hidden === 1 ? "" : "s"}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function dismiss(f: SignageFoundPi, on: boolean) {
    try {
      await sendJson(`/api/signage/discovery/found/${f.id}/${on ? "dismiss" : "undismiss"}`, "POST");
      void load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (forbidden) return <Forbidden />;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={Cpu}>Devices</PageTitle>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">The Raspberry Pis behind the screens. The dashboard reaches each one over SSH with its own key; nothing on a Pi listens for the dashboard.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} aria-haspopup="dialog" onClick={() => setFinderOpen(true)}>
            <Radar className="h-4 w-4" aria-hidden /> Find Pis
          </button>
          <button type="button" className={btnCls} disabled={selected.size === 0} onClick={() => void runIdentify(false)}>
            <ScanEye className="h-4 w-4" aria-hidden /> Identify selected ({selected.size})
          </button>
          <button type="button" className={btnCls} disabled={all.length === 0} onClick={() => void runIdentify(true)}>
            Identify all
          </button>
        </div>
      </div>
      <ErrorLine text={err} />
      {msg ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{msg}</p> : null}
      {identify ? <IdentifyPanel result={identify} onHide={() => void hideCodes()} onClose={() => setIdentify(null)} /> : null}
      {finderOpen ? <FinderModal onClose={closeFinder} onChanged={() => void load()} onArrived={(ids) => void arrived(ids)} /> : null}

      {anyDismissed ? (
        <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} /> Show dismissed
        </label>
      ) : null}

      {devices === null || found === null ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : all.length === 0 && waiting.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No devices yet. Use Find Pis to scan a subnet or type in addresses, then adopt what turns up.
        </p>
      ) : (
        <DeviceTable
          devices={all}
          found={waiting}
          flash={flash}
          selected={selected}
          onToggle={(id) =>
            setSelected((s) => {
              const n = new Set(s);
              if (n.has(id)) n.delete(id);
              else n.add(id);
              return n;
            })
          }
          onSetup={setSetupFor}
          onCode={setCodeFor}
          onDismiss={dismiss}
        />
      )}

      {others.length ? (
        <details className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
          <summary className="cursor-pointer text-sm font-medium text-slate-800 dark:text-slate-100">
            Other SSH hosts ({others.length}) <span className="font-normal text-slate-500 dark:text-slate-400">answered on port 22 but nothing says they are Raspberry Pis</span>
          </summary>
          <p className="my-2 text-sm text-slate-600 dark:text-slate-300">
            Servers, VMs and other equipment show up here. If a Pi is among them (for example one on a USB network adapter), set it up from here; the rest can be dismissed.
          </p>
          <FoundList rows={others} onSetup={setSetupFor} onCode={setCodeFor} onDismiss={dismiss} />
        </details>
      ) : null}

      {setupFor ? (
        <SetupModal
          found={setupFor}
          device={null}
          screens={screens.data ?? []}
          onClose={() => setSetupFor(null)}
          onDone={() => {
            setSetupFor(null);
            void load();
            void screens.reload();
          }}
        />
      ) : null}
      {codeFor ? <ShowCodeModal found={codeFor} onClose={() => setCodeFor(null)} /> : null}
    </div>
  );
}

interface FoundActionProps {
  onSetup: (f: SignageFoundPi) => void;
  onCode: (f: SignageFoundPi) => void;
  onDismiss: (f: SignageFoundPi, on: boolean) => void;
}

const FLASH_CLS = "animate-pulse outline-solid outline-2 -outline-offset-2 outline-brand-500";

/** One list: Pis found and not yet adopted (amber) above the devices. */
function DeviceTable({ devices, found, flash, selected, onToggle, ...actions }: { devices: SignageDevice[]; found: SignageFoundPi[]; flash: Set<string>; selected: Set<string>; onToggle: (id: string) => void } & FoundActionProps) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Devices">
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase text-slate-500 dark:text-slate-400">
          <tr>
            <th className="px-2 py-2">
              <span className="sr-only">Select</span>
            </th>
            <th className="px-2 py-2">Device</th>
            <th className="px-2 py-2">Screen</th>
            <th className="px-2 py-2">Address</th>
            <th className="px-2 py-2">State</th>
            <th className="px-2 py-2">Last seen</th>
            <th className="px-2 py-2">Pi time</th>
          </tr>
        </thead>
        <tbody>
          {found.map((f) => (
            <tr key={f.id} data-flash={flash.has(f.id) || undefined} className={`border-t border-amber-300 bg-amber-50 align-top dark:border-amber-800 dark:bg-amber-950/40 ${flash.has(f.id) ? FLASH_CLS : ""}`}>
              <td className="px-2 py-2" />
              <td className="px-2 py-2">
                <p className="font-medium text-slate-900 dark:text-slate-100">
                  {f.name ?? f.ip}
                  {f.isNew ? <span className="ml-2 rounded-sm bg-amber-200 px-1.5 py-0.5 text-xs text-amber-900 dark:bg-amber-800 dark:text-amber-100">New</span> : null}
                  {f.dismissed ? <span className="ml-2 text-xs text-slate-600 dark:text-slate-300">(dismissed)</span> : null}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {[f.evidenceText, f.mac, `first seen ${ago(f.firstSeenAt)}`].filter(Boolean).join(" · ")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <FoundActions f={f} {...actions} />
                </div>
              </td>
              <td className="px-2 py-2 text-slate-600 dark:text-slate-300">none</td>
              <td className="px-2 py-2 font-mono text-xs">{f.ip}</td>
              <td className="px-2 py-2 text-slate-600 dark:text-slate-300">Not adopted</td>
              <td className="px-2 py-2 text-slate-600 dark:text-slate-300">{ago(f.lastSeenAt)}</td>
              <td className="px-2 py-2" />
            </tr>
          ))}
          {devices.map((d) => (
            <tr key={d.id} className="border-t border-slate-200 align-top dark:border-slate-800">
              <td className="px-2 py-2">
                <input type="checkbox" className="h-4 w-4" checked={selected.has(d.id)} onChange={() => onToggle(d.id)} aria-label={`Select ${d.name}`} />
              </td>
              <td className="px-2 py-2">
                <Link href={`/signage/devices/${d.id}`} className="font-medium text-brand-600 hover:underline dark:text-brand-400">
                  {d.name}
                </Link>
                {!d.enabled ? <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">Disabled</span> : null}
                <p className="text-xs text-slate-500 dark:text-slate-400">{[d.model, d.agentVersion ? `agent ${d.agentVersion}` : null].filter(Boolean).join(" · ")}</p>
              </td>
              <td className="px-2 py-2">{d.screenId ? <Link href={`/signage/screens/${d.screenId}`} className="text-brand-600 hover:underline dark:text-brand-400">{d.screenName}</Link> : <span className="text-slate-500 dark:text-slate-400">none</span>}</td>
              <td className="px-2 py-2 font-mono text-xs">{d.ip}</td>
              <td className="px-2 py-2">
                <p className={d.enabled && d.online ? "text-emerald-700 dark:text-emerald-300" : "text-slate-600 dark:text-slate-300"}>
                  {d.status === "setting_up" ? "Adopting" : d.status === "resetting" ? "Being reset" : d.status === "failed" ? (d.lastError?.startsWith(FORGET_FAILED_PREFIX) ? "Reset failed" : "Adoption failed") : d.online ? "Online" : "Offline"}
                </p>
                <ProblemBadges problems={d.problems} />
              </td>
              <td className="px-2 py-2 text-slate-600 dark:text-slate-300">{ago(d.lastSeenAt)}</td>
              <td className="px-2 py-2 text-slate-600 dark:text-slate-300">
                <PiTime status={d.latest} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FoundActions({ f, onSetup, onCode, onDismiss }: { f: SignageFoundPi } & FoundActionProps) {
  if (f.dismissed) {
    return (
      <button type="button" className={btnCls} onClick={() => onDismiss(f, false)} aria-label={`Bring back ${f.ip}`}>
        Bring back
      </button>
    );
  }
  return (
    <>
      <button type="button" className={primaryCls} onClick={() => onSetup(f)} aria-label={`Adopt ${f.ip}`}>
        Adopt
      </button>
      <button type="button" className={btnCls} onClick={() => onCode(f)} aria-label={`Show a code on ${f.ip}`}>
        Show a code
      </button>
      <button type="button" className={btnCls} onClick={() => onDismiss(f, true)} aria-label={`Dismiss ${f.ip}`}>
        Dismiss
      </button>
    </>
  );
}

function FoundList({ rows, ...actions }: { rows: SignageFoundPi[] } & FoundActionProps) {
  return (
    <ul className="space-y-2">
      {rows.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-300 p-3 dark:border-slate-800">
          <div>
            <p className="font-medium text-slate-900 dark:text-slate-100">
              <span className="font-mono">{f.ip}</span>
              {f.name ? ` · ${f.name}` : ""}
              {f.dismissed ? <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">(dismissed)</span> : null}
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {f.evidenceText}
              {f.mac ? ` · ${f.mac}` : ""} · first seen {ago(f.firstSeenAt)}, last {ago(f.lastSeenAt)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <FoundActions f={f} {...actions} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Pis (not other SSH hosts) waiting to be adopted, or null when the list cannot be read. */
async function waitingPis(): Promise<SignageFoundPi[] | null> {
  const r = await fetch("/api/signage/discovery/found", { credentials: "same-origin", cache: "no-store" }).catch(() => null);
  if (!r?.ok) return null;
  return ((await r.json()) as SignageFoundPi[]).filter((f) => !f.knownDeviceId && !f.dismissed && isLikelyPi(f.evidence));
}

/** Subnets to look in (once, or continuously) and addresses typed by hand. */
function FinderModal({ onClose, onChanged, onArrived }: { onClose: () => void; onChanged: () => void; onArrived: (ids: string[]) => void }) {
  const id = useId();
  const [fresh, setFresh] = useState<SignageFoundPi[] | null>(null);
  const subnets = useSignageJson<SignageDiscoverySubnet[]>("discovery/subnets");
  const [cidr, setCidr] = useState("");
  const [label, setLabel] = useState("");
  const [continuous, setContinuous] = useState(true);
  const [interval, setIntervalMin] = useState(60);
  const [ips, setIps] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Say what turned up, then close and highlight it in the list.
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => onArrived(fresh.map((f) => f.id)), ARRIVED_MS);
    return () => clearTimeout(t);
    // onArrived is a new function on every render of the page (it polls), which must not restart the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  const close = () => (fresh ? onArrived(fresh.map((f) => f.id)) : onClose());

  async function act<T>(key: string, fn: () => Promise<T>, done: (r: T) => string, scans = false) {
    setBusy(key);
    setErr(null);
    setMsg(null);
    try {
      const before = scans ? await waitingPis() : null;
      const r = await fn();
      setMsg(done(r));
      if (before) {
        const known = new Set(before.map((f) => f.id));
        const added = ((await waitingPis()) ?? []).filter((f) => !known.has(f.id));
        if (added.length) setFresh(added);
      }
      void subnets.reload();
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const foundText = (r: { found: number; newFound: number; other?: number }) =>
    `Found ${r.found} Pi${r.found === 1 ? "" : "s"}, ${r.newFound} new.${r.other ? ` ${r.other} other SSH host${r.other === 1 ? "" : "s"} listed separately.` : ""}`;

  return (
    <DialogFrame
      onClose={close}
      labelledBy={`${id}-h`}
      className="max-h-[calc(100dvh-2rem)] w-full max-w-2xl space-y-4 overflow-y-auto rounded-lg border border-slate-300 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${id}-h`} className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
          <Radar className="h-4 w-4" aria-hidden /> Find Pis
        </h2>
        <button type="button" className={btnCls} onClick={close}>
          Close
        </button>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        A scan knocks on port 22 across a subnet and looks for Raspberry Pi network cards, the setup banner or a Debian SSH server. It never signs in. A continuous subnet is scanned on its own and newly seen Pis are marked New.
      </p>
      {subnets.data?.length ? (
        <ul className="space-y-2">
          {subnets.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 p-2 text-sm dark:bg-slate-900">
              <span>
                <span className="font-mono">{s.cidr}</span>
                {s.label ? ` · ${s.label}` : ""} · {s.continuous ? `every ${s.intervalMin} min` : "by hand"} · last {ago(s.lastRunAt)}
                {s.lastFound !== null ? `, ${s.lastFound} found` : ""}
                {s.running ? " · scanning…" : ""}
              </span>
              <span className="flex gap-2">
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => void act(`c${s.id}`, () => sendJson(`/api/signage/discovery/subnets/${s.id}`, "PATCH", { continuous: !s.continuous }), () => (s.continuous ? "Continuous scanning off." : "Continuous scanning on."))}
                >
                  {s.continuous ? "Stop scanning by itself" : "Scan by itself"}
                </button>
                <button type="button" className={btnCls} disabled={busy !== null || s.running} onClick={() => void act(`s${s.id}`, () => sendJson<{ found: number; newFound: number; other?: number }>(`/api/signage/discovery/subnets/${s.id}/scan`, "POST"), foundText, true)}>
                  {busy === `s${s.id}` ? "Scanning…" : "Scan now"}
                </button>
                <button
                  type="button"
                  className={dangerCls}
                  aria-label={`Remove ${s.cidr}`}
                  onClick={() => {
                    if (window.confirm(`Stop looking in ${s.cidr}?`)) void act(`d${s.id}`, () => sendJson(`/api/signage/discovery/subnets/${s.id}`, "DELETE"), () => `${s.cidr} removed.`);
                  }}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void act("add", () => sendJson("/api/signage/discovery/subnets", "POST", { cidr: cidr.trim(), label: label.trim(), continuous, intervalMin: interval }), () => {
            setCidr("");
            setLabel("");
            return "Subnet added.";
          });
        }}
      >
        <div>
          <Label htmlFor={`${id}-c`}>Subnet</Label>
          <input id={`${id}-c`} className={inputCls} value={cidr} onChange={(e) => setCidr(e.target.value)} placeholder="10.20.30.0/24" required />
        </div>
        <div>
          <Label htmlFor={`${id}-l`}>Label (optional)</Label>
          <input id={`${id}-l`} className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="TV VLAN" />
        </div>
        <div>
          <Label htmlFor={`${id}-i`}>Every (min)</Label>
          <input id={`${id}-i`} type="number" min={15} max={1440} className={inputCls} value={interval} onChange={(e) => setIntervalMin(Number(e.target.value) || 60)} disabled={!continuous} />
        </div>
        <div className="flex items-end gap-2">
          <label className="inline-flex min-h-[32px] items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} /> By itself
          </label>
          <button type="submit" className={primaryCls} disabled={busy !== null}>
            Add
          </button>
          <button
            type="button"
            className={btnCls}
            disabled={busy !== null || !cidr.trim()}
            onClick={() => void act("once", () => sendJson<{ found: number; newFound: number; other?: number }>("/api/signage/discovery/scan", "POST", { cidr: cidr.trim() }), foundText, true)}
          >
            {busy === "once" ? "Scanning…" : "Scan once"}
          </button>
        </div>
      </form>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const list = ips.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
          void act("ips", () => sendJson<{ found: number; newFound: number; other?: number; unreachable: string[] }>("/api/signage/discovery/ips", "POST", { ips: list }), (r) => {
            setIps("");
            return `${foundText(r)}${r.unreachable.length ? ` No answer from ${r.unreachable.join(", ")}.` : ""}`;
          }, true);
        }}
      >
        <Label htmlFor={`${id}-ips`} hint="Separated by spaces, commas or new lines.">
          Or add addresses
        </Label>
        <div className="flex gap-2">
          <input id={`${id}-ips`} className={inputCls} value={ips} onChange={(e) => setIps(e.target.value)} placeholder="10.20.30.41 10.20.30.42" />
          <button type="submit" className={btnCls} disabled={busy !== null || !ips.trim()}>
            {busy === "ips" ? "Looking…" : "Look"}
          </button>
        </div>
      </form>
      <ErrorLine text={err} />
      {msg ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{msg}</p> : null}
      {fresh ? (
        <p role="status" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
          New: {fresh.map((f) => (f.name ? `${f.name} (${f.ip})` : f.ip)).join(", ")}. Closing to show {fresh.length === 1 ? "it" : "them"} in the list…
        </p>
      ) : null}
    </DialogFrame>
  );
}

function IdentifyPanel({ result, onHide, onClose }: { result: SignageIdentifyResult; onHide: () => void; onClose: () => void }) {
  return (
    <Modal title="Codes on the screens" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600 dark:text-slate-300">Each TV shows its code until {new Date(result.until).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {result.devices.map((d) => (
            <li key={d.deviceId} className="rounded-md border border-slate-300 p-2 dark:border-slate-800">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{d.name}</p>
              {d.code ? <p className="font-mono text-3xl font-bold tracking-widest text-slate-900 dark:text-slate-100">{d.code}</p> : <p className="text-sm text-rose-700 dark:text-rose-300">{d.error ?? "Not reached"}</p>}
              <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{d.ip}</p>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onHide}>
            Hide codes now
          </button>
          <button type="button" className={primaryCls} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
