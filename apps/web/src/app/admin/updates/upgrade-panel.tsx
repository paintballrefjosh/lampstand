"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { isOpenUpgradeState, type UpgradeStatus, type UpgradeStepState } from "@lampstand/shared";
import { LocalDateTime } from "@/components/local-date-time";
import { usePoll } from "@/lib/use-poll";

const WHEN: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
const BOX = "rounded-md border p-3 text-sm";
const QUIET = "text-xs text-slate-600 dark:text-slate-400";
const BUTTON =
  "inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-900";

const STATE: Record<UpgradeStepState, string> = {
  queued: "Waiting to start",
  running: "Running",
  succeeded: "Succeeded",
  rolled_back: "Did not work: the previous version is running again",
  failed: "Failed",
  interrupted: "Interrupted: check the server",
  canceled: "Canceled",
};
const PHASE: Record<string, string> = {
  backup: "Backing up the database",
  images: "Getting the new version ready (the site keeps running)",
  migrate: "Updating the database",
  swap: "Restarting",
  verify: "Checking the new version",
  tidy: "Cleaning up",
};

type Action = "start" | "rollback";

/** Start, follow and undo an upgrade. The app restarts in the middle, so a failed read is normal while one runs. */
export function UpgradePanel() {
  const [status, setStatus] = useState<UpgradeStatus | null>(null);
  const [lost, setLost] = useState(false);
  const [asking, setAsking] = useState<Action | null>(null);
  const [secret, setSecret] = useState("");
  const [unchecked, setUnchecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const build = useRef<string | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/v1/admin/updates/upgrade", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) throw new Error(`status ${res.status}`);
      setStatus((await res.json()) as UpgradeStatus);
      setLost(false);
    } catch {
      setLost(true);
    }
  }

  const running = !!status?.rollout && isOpenUpgradeState(status.rollout.state);
  usePoll(load, running || lost ? 3_000 : 15_000);

  // Once the new build answers, this page's own code is the old one: load it again.
  useEffect(() => {
    if (!status?.runningBuild) return;
    if (build.current && build.current !== status.runningBuild && !running) window.location.reload();
    build.current ??= status.runningBuild;
  }, [status?.runningBuild, running]);

  async function send(path: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/updates/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = (data as { message?: unknown } | null)?.message;
        throw new Error(res.status === 429 ? "Too many tries. Wait a minute." : typeof message === "string" ? message : `status ${res.status}`);
      }
      setStatus(data as UpgradeStatus);
      setAsking(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSecret("");
      setBusy(false);
    }
  }

  if (!status) return lost ? <p className={QUIET}>Could not read the upgrade status. Trying again.</p> : null;
  const { plan, blockers, rollout, confirmWith } = status;
  const target = plan?.target ?? null;
  const rollbackTo = plan?.rollbackTo ?? null;
  const cluster = (plan?.nodes.length ?? 0) > 1;
  const waiting = !!rollout?.steps.some((s) => s.state === "queued");
  const stalled = !!rollout?.steps.some((s) => s.stalled);
  const blocked = blockers.length > 0;

  function confirm(e: React.FormEvent) {
    e.preventDefault();
    const proof = confirmWith === "code" ? { code: secret.trim() } : { password: secret };
    void send(asking!, asking === "start" ? { target: target!.commit, acceptUnchecked: unchecked, ...proof } : proof);
  }

  return (
    <section aria-labelledby="upgrade-heading" className="space-y-3 rounded-md border border-slate-300 p-4 dark:border-slate-800" data-testid="upgrade-panel">
      <h2 id="upgrade-heading" className="text-base font-semibold">
        Upgrade from here
      </h2>

      {lost ? (
        <p role="status" className={`${BOX} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200`}>
          Reconnecting. The app restarts during an upgrade; this page carries on by itself. If it stays like this, the log is on the server in
          data/upgrade/.
        </p>
      ) : null}

      {plan && plan.unfinished.length > 0 && !running ? (
        <p role="status" className={`${BOX} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200`}>
          An earlier upgrade did not finish{cluster ? ` on ${plan.unfinished.join(", ")}` : ""}. Upgrading again completes it.
        </p>
      ) : null}

      {target ? (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            {target.version ?? "A newer version"} (<span className="font-mono">{target.commit.slice(0, 7)}</span>), {target.commits} change
            {target.commits === 1 ? "" : "s"} ahead. {target.ciChecked ? "Its tests passed." : "Its test results could not be checked."}
          </li>
          <li>
            {target.migrations} database change{target.migrations === 1 ? "" : "s"}. A backup is taken first when the database is the bundled one;
            an external database is not backed up here.
          </li>
          <li>The new images are {target.images === "pull" ? "downloaded" : "built on this server, which takes several minutes"}.</li>
          {cluster ? <li>One node at a time: {plan!.upgrade.join(", then ")}. The others keep serving; the first failure stops it.</li> : null}
          {target.infraChanged ? <li>Server configuration changed: more than the app restarts.</li> : null}
          {target.newSettings.length > 0 ? <li>New settings in .env.example: {target.newSettings.join(", ")}.</li> : null}
        </ul>
      ) : plan && !blockers.length ? (
        <p className="text-sm">There is nothing newer to install.</p>
      ) : null}

      {blocked ? (
        <ul className="space-y-2" aria-label="Why upgrading is off">
          {blockers.map((b) => (
            <li key={b.id} className={`${BOX} border-slate-300 dark:border-slate-700`}>
              <p className="font-medium">{b.reason}</p>
              <p className="wrap-break-word">{b.fix}</p>
              {b.link ? (
                <Link href={b.link.href} className="underline">
                  {b.link.label}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={BUTTON} disabled={blocked || !target} onClick={() => setAsking("start")}>
          Upgrade{target?.version ? ` to ${target.version}` : ""}
        </button>
        {rollbackTo ? (
          <button type="button" className={BUTTON} disabled={blocked} onClick={() => setAsking("rollback")}>
            Go back to {rollbackTo.version ?? rollbackTo.commit.slice(0, 7)}
          </button>
        ) : null}
        {waiting || stalled ? (
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void send("cancel", {})}>
            {stalled ? "Give up on the silent node" : rollout?.state === "queued" ? "Cancel" : "Stop after this node"}
          </button>
        ) : null}
      </div>

      {asking ? (
        <form onSubmit={confirm} className={`${BOX} space-y-2 border-slate-300 dark:border-slate-700`}>
          <p className="font-medium">
            {asking === "start" ? "Upgrade now?" : "Go back to the earlier version now?"} {cluster ? "Each node is restarted in turn." : "The site is unavailable for a short time while it restarts."}
          </p>
          {asking === "start" && target && !target.ciChecked ? (
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={unchecked} onChange={(e) => setUnchecked(e.target.checked)} className="mt-1" />
              <span>Install it although its test results could not be checked.</span>
            </label>
          ) : null}
          <label className="block">
            <span className="block">{confirmWith === "code" ? "Code from your authenticator" : "Your password"}</span>
            <input
              type={confirmWith === "code" ? "text" : "password"}
              inputMode={confirmWith === "code" ? "numeric" : undefined}
              autoComplete={confirmWith === "code" ? "one-time-code" : "current-password"}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              required
              className="mt-1 w-full max-w-xs rounded-md border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-700"
            />
          </label>
          <div className="flex gap-2">
            <button type="submit" className={BUTTON} disabled={busy || !secret || (asking === "start" && !!target && !target.ciChecked && !unchecked)}>
              {asking === "start" ? "Upgrade" : "Go back"}
            </button>
            <button type="button" className={BUTTON} onClick={() => { setAsking(null); setSecret(""); setError(null); }}>
              Not now
            </button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : null}

      {rollout ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{rollout.kind === "rollback" ? "Last change: going back" : "Last upgrade"}</h3>
          <p className={QUIET}>
            <LocalDateTime value={rollout.createdAt} options={WHEN} />
            {rollout.requestedBy ? `, started by ${rollout.requestedBy}` : ""}
          </p>
          {rollout.steps.map((s) => (
            <div key={s.nodeId} className="text-sm">
              <p role="status">
                <span className="font-medium">{s.nodeId}:</span> {STATE[s.state]}
                {s.state === "running" && s.phase ? ` - ${PHASE[s.phase] ?? s.phase}` : ""}
                {s.stalled ? ". Its updater has stopped reporting: check that node." : ""}
              </p>
              {s.log ? (
                <details>
                  <summary className="cursor-pointer underline">Log</summary>
                  <pre tabIndex={0} className="mt-1 max-h-80 overflow-auto rounded-md border border-slate-300 p-2 text-xs dark:border-slate-700">
                    {s.log}
                  </pre>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
