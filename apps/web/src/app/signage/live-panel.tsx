"use client";

import { useState } from "react";
import { Cast, GalleryHorizontal } from "lucide-react";
import type { SignageLiveAllResult, SignageLiveStatus, SignageLiveTarget, SignageScreen, SignageScreenGroup } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { ErrorLine, btnCls, inputCls, when } from "./signage-ui";

/** A screen's live feed: where it stands, what is wrong, and the two buttons. */
export function LivePanel({ screen, write }: { screen: SignageScreen; write: boolean }) {
  const [s, setS] = useState<SignageLiveStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async () => {
    const r = await fetch(`/api/signage/screens/${screen.id}/live`, { credentials: "same-origin", cache: "no-store" });
    if (r.ok) setS((await r.json()) as SignageLiveStatus);
  };
  usePoll(load, 3_000);

  async function go(target: SignageLiveTarget) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await sendJson<{ ok: boolean; message: string }>(`/api/signage/screens/${screen.id}/live`, "POST", { target });
      setMsg({ ok: r.ok, text: r.message });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
      void load();
    }
  }

  const timer = s?.timer;
  return (
    <section aria-labelledby="live-feed-h" className="space-y-3 rounded-lg border border-slate-300 p-4 dark:border-slate-800">
      <h2 id="live-feed-h" className="text-base font-semibold text-slate-900 dark:text-slate-100">
        Live feed
      </h2>
      {s ? (
        <>
          <p className="text-sm text-slate-700 dark:text-slate-200">
            {s.pending ? "Switching to " : "Last told to show "}
            <strong>{s.target === "live" ? "the live feed" : "the slides"}</strong>
            {s.liveSince ? ` since ${when(s.liveSince)}` : ""}
            {s.returnsAt ? `; back to the slides by ${when(s.returnsAt)} at the latest` : ""}.
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {!timer
              ? "Follows no timer: use the buttons."
              : timer.proPresenter === "ok" && timer.found
                ? `Timer "${timer.name}"${timer.machine ? ` on ${timer.machine}` : ""}: ${timer.running === null ? "in a state the dashboard does not know" : timer.running ? "running" : "stopped"}.`
                : `Timer "${timer.name}"${timer.machine ? ` on ${timer.machine}` : ""}: cannot be read.`}
          </p>
          {s.problems.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-amber-800 dark:text-amber-200">
              {s.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {s.last ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Last switch {when(s.last.at)}, to {s.last.target === "live" ? "the live feed" : "the slides"} ({s.last.reason}):{" "}
              <span className={s.last.ok ? "text-emerald-700 dark:text-emerald-300" : "font-medium text-rose-700 dark:text-rose-300"}>{s.last.ok ? "done" : "failed"}</span>. {s.last.message}
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      )}
      {write ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} disabled={busy} onClick={() => void go("live")}>
            <Cast className="h-4 w-4" aria-hidden /> Go live
          </button>
          <button type="button" className={btnCls} disabled={busy} onClick={() => void go("slides")}>
            <GalleryHorizontal className="h-4 w-4" aria-hidden /> Back to slides
          </button>
        </div>
      ) : null}
      <p role="status" className={`text-sm ${msg?.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
        {busy ? <span className="text-slate-500 dark:text-slate-400">Switching the TV…</span> : msg?.text}
      </p>
    </section>
  );
}

/** Both buttons for every screen with a live feed, or one screen group's. `only`: the groups the person may switch (then never every screen). */
export function LiveAllBar({ screens, groups, only }: { screens: SignageScreen[]; groups: SignageScreenGroup[]; only?: readonly string[] }) {
  const live = screens.filter((s) => s.liveInput && s.enabled);
  const usable = groups.filter((g) => live.some((s) => s.groupIds.includes(g.id)) && (!only || only.includes(g.id)));
  const [picked, setGroupId] = useState("");
  const groupId = picked || (only ? (usable[0]?.id ?? "") : "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!live.length || (only && !usable.length)) return null;

  async function go(target: SignageLiveTarget) {
    setBusy(true);
    setDone(null);
    setErr(null);
    try {
      const r = await sendJson<SignageLiveAllResult>("/api/signage/live", "POST", { target, groupId: groupId || null });
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length) setErr(failed.map((x) => `${x.name}: ${x.message}`).join(" · "));
      setDone(`${r.results.length - failed.length} of ${r.results.length} screen${r.results.length === 1 ? "" : "s"} done.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={only ? "Live feed on your screen groups" : "Live feed on every screen"} className="space-y-2 rounded-lg border border-slate-300 p-4 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-base font-semibold text-slate-900 dark:text-slate-100">Live feed</h2>
        {usable.length ? (
          <select aria-label="Which screens" className={`${inputCls} w-auto`} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            {only ? null : <option value="">Every screen with a live feed ({live.length})</option>}
            {usable.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        ) : null}
        <button type="button" className={btnCls} disabled={busy} onClick={() => void go("live")}>
          <Cast className="h-4 w-4" aria-hidden /> Go live
        </button>
        <button type="button" className={btnCls} disabled={busy} onClick={() => void go("slides")}>
          <GalleryHorizontal className="h-4 w-4" aria-hidden /> Back to slides
        </button>
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
          {busy ? "Switching the TVs…" : done}
        </p>
      </div>
      <ErrorLine text={err} />
    </section>
  );
}
