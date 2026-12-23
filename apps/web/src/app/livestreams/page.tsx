"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { MonitorPlay, Plus, Settings as SettingsIcon } from "lucide-react";
import { PERMISSIONS, type Livestream } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { Meter, Picture, ProblemLines, STATE_LABEL, ago, platformLabel, representative } from "./livestream-ui";
import { LivestreamFormModal } from "./livestream-form";

/** Every stream as a tile, like a multiviewer: its latest still, whether it is live, its loudness and any problem. */
export default function LivestreamsPage() {
  const me = useViewer();
  const [rows, setRows] = useState<Livestream[] | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const canWrite = can(me, PERMISSIONS.LIVESTREAMS_WRITE_ANY);
  const canAdmin = can(me, PERMISSIONS.LIVESTREAMS_ADMIN);

  const load = useCallback(async () => {
    const r = await fetch("/api/livestreams", { credentials: "same-origin", cache: "no-store" });
    if (r.status === 403) return setForbidden(true);
    if (r.ok) setRows((await r.json()) as Livestream[]);
  }, []);
  usePoll(load, 15_000);

  if (forbidden) return <p className="text-sm text-slate-600 dark:text-slate-300">Your groups do not include Livestreams.</p>;

  const live = rows?.filter((s) => s.live).length ?? 0;
  const problems = rows?.filter((s) => s.state === "problem").length ?? 0;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle icon={MonitorPlay}>Livestreams</PageTitle>
          {rows && rows.length ? (
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {live} of {rows.length} live{problems ? `, ${problems} with a problem` : ""}. Sound and picture are sampled every few minutes while a stream is live.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canAdmin ? (
            <Link href="/livestreams/settings" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
              <SettingsIcon className="h-4 w-4" aria-hidden /> Settings
            </Link>
          ) : null}
          {canWrite ? (
            <button onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">
              <Plus className="h-4 w-4" aria-hidden /> Add a stream
            </button>
          ) : null}
        </div>
      </div>

      {rows === null ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          <p className="font-medium text-slate-900 dark:text-slate-100">No streams yet.</p>
          <p className="mt-1">
            Add the service, with each place it streams to (a YouTube channel&apos;s live page, a Facebook page, a Resi or other HLS link) and when it should be
            live. The dashboard then says whether each is live when it should be, and listens to it and looks at it every few minutes.
          </p>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((s) => {
            const rep = representative(s);
            const many = s.destinations.length > 1;
            return (
              <li key={s.id} className="flex flex-col rounded-md border border-slate-300 dark:border-slate-800">
                <Link href={`/livestreams/${s.id}`} className="block focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-brand-500">
                  <Picture s={s} />
                  {/* Added to the link's text, not an aria-label: the name must include what is shown on the picture. */}
                  <span className="sr-only">{s.name}: open</span>
                </Link>
                <div className="flex flex-1 flex-col gap-2 p-3">
                  <div>
                    <Link href={`/livestreams/${s.id}`} className="font-medium text-slate-900 hover:underline dark:text-slate-100">
                      {s.name}
                    </Link>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {s.destinations.map((d) => platformLabel(d)).join(", ")} · checked {ago(s.statusCheckedAt)}
                      {s.encoder ? ` · ${s.encoder.name} ${s.encoder.status}` : ""}
                    </p>
                  </div>
                  {rep?.live && rep.sample ? <Meter label="Loudness" value={rep.sample.loudnessLufs} unit="LUFS" band={[-24, -14]} quietBelow={s.silenceDb + 3} /> : null}
                  {many ? (
                    <ul className="space-y-0.5 text-xs">
                      {s.destinations.map((d) => (
                        <li key={d.id} className="flex flex-wrap items-baseline justify-between gap-x-2">
                          <span className="text-slate-700 dark:text-slate-200">{platformLabel(d)}</span>
                          <span className={d.state === "problem" ? "font-medium text-red-700 dark:text-red-300" : d.state === "live" ? "font-medium text-emerald-700 dark:text-emerald-300" : "text-slate-500 dark:text-slate-400"}>
                            {d.state === "problem" && d.live ? "Live, problem" : STATE_LABEL[d.state]}
                            {d.live && d.viewers !== null ? `, ${d.viewers.toLocaleString()} watching` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {s.destinations.map((d) => (
                    <div key={d.id}>
                      {many && (d.problems.length || d.sampleProblems.length || d.lastError) ? <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{platformLabel(d)}</p> : null}
                      <ProblemLines s={d} />
                    </div>
                  ))}
                  {s.setupProblem ? <p className="text-sm text-amber-800 dark:text-amber-300">{s.setupProblem}</p> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <LivestreamFormModal
          initial={null}
          onClose={() => setAdding(false)}
          onSaved={(s) => {
            setAdding(false);
            window.location.assign(`/livestreams/${s.id}`);
          }}
        />
      ) : null}
    </div>
  );
}
