"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpCircle, CheckCircle2, RefreshCw } from "lucide-react";
import { describeUpdateInterval, type UpdateStatus } from "@lampstand/shared";
import { LocalDateTime } from "@/components/local-date-time";
import { UpgradePanel } from "./upgrade-panel";

const WHEN: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
const BOX = "rounded-md border p-3 text-sm";

export function UpdatesView({ initial }: { initial: UpdateStatus }) {
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { check } = status;

  async function checkNow() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/admin/updates/check", { method: "POST", credentials: "same-origin" });
      if (!res.ok) throw new Error(`status ${res.status}`);
      setStatus((await res.json()) as UpdateStatus);
    } catch (e) {
      setError(`Could not check: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="updates-view">
      {!status.enabled ? (
        <p className={`${BOX} border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-300`}>
          Checking for new versions is switched off in{" "}
          <Link href="/admin/settings/site/updates" className="underline">
            Site settings
          </Link>
          .
        </p>
      ) : status.available ? (
        <p className={`${BOX} flex gap-2 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200`}>
          <ArrowUpCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          Version {check?.latestVersion} is available. This server runs {status.runningVersion}. Upgrade below, or the way you
          installed it (see the installation guide).
        </p>
      ) : check && !check.error ? (
        <p className={`${BOX} flex gap-2 border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200`}>
          <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          This server runs {status.runningVersion}, and no newer version was found.
        </p>
      ) : (
        <p className={`${BOX} border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-300`}>
          This server runs {status.runningVersion}. {check ? null : "No check has run yet."}
        </p>
      )}
      {check?.error ? <p className="text-sm text-rose-700 dark:text-rose-300">The last check failed: {check.error}</p> : null}
      {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void checkNow()}
          disabled={busy || !status.enabled}
          className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-900"
        >
          <RefreshCw aria-hidden className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} /> Check now
        </button>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          {check ? <>Last checked <LocalDateTime value={check.checkedAt} options={WHEN} />. </> : null}
          Source: the master branch of{" "}
          <a className="underline" href={status.repository} target="_blank" rel="noreferrer">
            {status.repository}
          </a>
          . Checked {describeUpdateInterval(status.interval)}.
        </p>
      </div>

      <UpgradePanel />

      {status.available && check && check.commits.length > 0 ? (
        <section aria-labelledby="changes">
          <h2 id="changes" className="text-base font-semibold">
            {check.approximate ? "Latest changes on master" : `Changes up to ${check.latestVersion}`}
          </h2>
          {check.approximate ? (
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              The running build could not be matched to a commit in the repository, so some of these may already be installed.
            </p>
          ) : check.totalCommits > check.commits.length ? (
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              The newest {check.commits.length} of {check.totalCommits} changes.
            </p>
          ) : null}
          <ul className="mt-2 divide-y divide-slate-200 rounded-md border border-slate-300 dark:divide-slate-800 dark:border-slate-800">
            {check.commits.map((c) => (
              <li key={c.sha} className="px-4 py-3">
                <p className="text-sm font-medium">{c.title}</p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {c.date ? <><LocalDateTime value={c.date} options={WHEN} /> &middot; </> : null}
                  <a
                    className="font-mono underline"
                    href={`${check.commitUrlBase}${c.sha}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {c.sha.slice(0, 7)}
                  </a>
                </p>
                {c.body ? <p className="mt-1 whitespace-pre-wrap wrap-break-word text-sm text-slate-700 dark:text-slate-300">{c.body}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
