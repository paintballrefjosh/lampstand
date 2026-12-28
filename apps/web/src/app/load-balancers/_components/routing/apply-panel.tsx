"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LbApply, LbChange, LbPlan } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { lbCall } from "./lb-client";
import { applyBlockReason, applyOutcome, nextStep, planChangeCount, planDriftCount } from "./lb-logic";
import { lbBtnPrimary, lbBtnSecondary, lbCard, lbError, lbMuted, lbOk, lbRow, lbTable, lbTableWrap, lbTd, lbTh, lbWarn } from "./lb-ui";

const TONE_CLASS = {
  ok: lbOk,
  warn: lbWarn,
  bad: lbError,
  busy: "rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
} as const;

function changeLine(c: LbChange): string {
  const verb = c.action === "add" ? "Add" : c.action === "remove" ? "Remove" : "Change";
  return `${verb} ${c.object}`;
}

function ChangeList({ items, label }: { items: LbChange[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">{label}</p>
      <ul className="space-y-2 text-sm">
        {items.map((c, i) => (
          <li key={`${c.object}-${i}`} className="rounded-sm border border-slate-200 p-2 dark:border-slate-800">
            <div className="font-medium">{changeLine(c)}</div>
            {c.before !== null || c.after !== null ? (
              <pre tabIndex={0} aria-label={`Change to ${changeLine(c)}`} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-slate-700 dark:text-slate-300">
                {c.before !== null ? `- ${c.before}\n` : ""}
                {c.after !== null ? `+ ${c.after}` : ""}
              </pre>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Review the difference for every node, then apply it. Apply sends the plan's id, so only what was reviewed goes out. */
export function ApplyPanel({
  clusterId,
  nodeNames,
  canChange,
  configured,
  version,
  onApplied,
}: {
  clusterId: string;
  nodeNames: Record<string, string>;
  canChange: boolean;
  /** Whether any backend or endpoint is saved. With none, and nothing ever applied, no change is waiting on anyone. */
  configured: boolean;
  /** Changes whenever the desired state is edited; a plan from before it is dropped. */
  version: number;
  onApplied: () => void;
}) {
  const [plan, setPlan] = useState<LbPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [active, setActive] = useState<LbApply | null>(null);
  const [history, setHistory] = useState<LbApply[]>([]);
  const [shown, setShown] = useState<LbApply | null>(null);

  useEffect(() => {
    setPlan(null);
    setPlanError(null);
  }, [version]);

  const loadHistory = useCallback(async () => {
    const res = await lbCall<LbApply[]>("GET", `clusters/${clusterId}/applies`);
    if (res.ok) setHistory(res.data);
  }, [clusterId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const running = active !== null && active.status === "running";

  // Whether the saved routing differs from the nodes, found by planning quietly: only a plan sees deletions and hand edits.
  const [pending, setPending] = useState(false);
  const checkSeq = useRef(0);
  const checkPending = useCallback(async () => {
    const seq = ++checkSeq.current;
    const res = await lbCall<LbPlan>("GET", `clusters/${clusterId}/plan`);
    // A failed check leaves the last answer; a slow one never overwrites a newer one.
    if (res.ok && seq === checkSeq.current) setPending(planChangeCount(res.data) > 0);
  }, [clusterId]);

  usePoll(checkPending, 60_000, { enabled: canChange && !running });

  useEffect(() => {
    if (canChange && version > 0) void checkPending();
  }, [canChange, version, checkPending]);

  // While an apply runs, read its log and status until it finishes.
  const follow = useCallback(async () => {
    if (!active) return;
    const res = await lbCall<LbApply>("GET", `applies/${active.id}`);
    if (!res.ok) return;
    setActive(res.data);
    if (res.data.status !== "running") {
      setShown(res.data);
      void loadHistory();
      onApplied();
    }
  }, [active, loadHistory, onApplied]);

  usePoll(follow, 1_500, { enabled: running, immediate: false });

  async function review() {
    setReviewing(true);
    setPlanError(null);
    const res = await lbCall<LbPlan>("GET", `clusters/${clusterId}/plan`);
    setReviewing(false);
    if (!res.ok) {
      setPlanError(res.message);
      setPlan(null);
      return;
    }
    setApplyError(null);
    checkSeq.current++;
    setPending(planChangeCount(res.data) > 0);
    setPlan(res.data);
  }

  async function apply() {
    if (!plan) return;
    setApplying(true);
    setApplyError(null);
    const res = await lbCall<LbApply>("POST", `clusters/${clusterId}/apply`, { planId: plan.planId });
    setApplying(false);
    if (!res.ok) {
      setApplyError(res.message);
      return;
    }
    setActive(res.data);
    setShown(res.data);
    setPlan(null);
    checkSeq.current++;
    setPending(false);
  }

  const blockReason = applyBlockReason(plan, canChange);
  const changes = plan ? planChangeCount(plan) : 0;
  const drift = plan ? planDriftCount(plan) : 0;
  const waiting = pending && (configured || history.length > 0);
  const next = nextStep({ plan, pending: waiting, canChange, busy: reviewing || applying || running, applyFailed: applyError !== null });

  return (
    <section aria-labelledby="lb-apply-title" className="space-y-4">
      <div>
        <h2 id="lb-apply-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Review and apply
        </h2>
        <p className={lbMuted}>
          Lampstand compares the saved routing with each node. Nothing is sent to a node until you apply the reviewed plan.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={next === "review" ? `${lbBtnPrimary} lb-next` : lbBtnSecondary} disabled={reviewing || running} onClick={() => void review()}>
          {reviewing ? "Reviewing..." : "Review changes"}
        </button>
        {canChange ? (
          <>
            <button type="button" className={next === "apply" ? `${lbBtnPrimary} lb-next` : lbBtnPrimary} disabled={blockReason !== null || applying || running} aria-describedby="lb-apply-reason" onClick={() => void apply()}>
              {applying ? "Starting..." : "Apply"}
            </button>
            <span id="lb-apply-reason" className={lbMuted}>
              {next === "review" && !plan
                ? "Saved changes are not on the nodes yet. Review them next."
                : (blockReason ?? `Ready: ${changes} change${changes === 1 ? "" : "s"} on the nodes. Apply them next.`)}
            </span>
          </>
        ) : (
          <span className={lbMuted}>Only a load balancer admin can apply changes.</span>
        )}
      </div>

      {planError ? (
        <p role="alert" className={lbError}>
          {planError}
        </p>
      ) : null}
      {applyError ? (
        <p role="alert" className={lbError}>
          {applyError}
        </p>
      ) : null}

      {plan ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Reviewed at {new Date(plan.generatedAt).toLocaleString()}. {changes} change{changes === 1 ? "" : "s"}
            {drift ? `, ${drift} edited by hand` : ""}.
          </p>
          {plan.blockers.length > 0 ? (
            <div role="alert" className={lbError}>
              <p className="font-medium">Apply is blocked:</p>
              <ul className="ml-5 list-disc">
                {plan.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {plan.nodes.map((n) => (
            <div key={n.nodeId} className={lbCard}>
              <h3 className="text-sm font-semibold">
                {n.name} {n.reachable ? null : <span className="font-normal text-rose-700 dark:text-rose-300">(not reachable)</span>}
              </h3>
              {n.error ? <p className="mt-1 text-sm text-rose-700 dark:text-rose-300">{n.error}</p> : null}
              {n.changes.length === 0 && n.drift.length === 0 && !n.error ? <p className={`mt-1 ${lbMuted}`}>Already matches the saved routing.</p> : null}
              <div className="mt-2 space-y-3">
                <ChangeList items={n.changes} label="Changes" />
                {n.drift.length > 0 ? (
                  <div role="note" className={lbWarn}>
                    <p className="font-medium">Edited by hand on this node since the last apply. Applying replaces these:</p>
                    <ul className="ml-5 list-disc">
                      {n.drift.map((c, i) => (
                        <li key={`${c.object}-${i}`}>{changeLine(c)}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {active ? (
        <div className="space-y-2" aria-live="polite">
          <p className={TONE_CLASS[applyOutcome(active).tone]} role="status">
            {applyOutcome(active).text}
            {active.error ? ` ${active.error}` : ""}
          </p>
          <ApplyLog apply={active} nodeNames={nodeNames} />
        </div>
      ) : null}

      <section aria-labelledby="lb-history-title" className="space-y-2">
        <h3 id="lb-history-title" className="text-sm font-semibold text-slate-800 dark:text-slate-200">
          Apply history
        </h3>
        {history.length === 0 ? (
          <p className={lbMuted}>No applies yet.</p>
        ) : (
          <div className={lbTableWrap} tabIndex={0} role="region" aria-label="Apply history, scrolls sideways on small screens">
            <table className={lbTable}>
              <caption className="sr-only">Previous applies, newest first</caption>
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={lbTh}>
                    Started
                  </th>
                  <th scope="col" className={lbTh}>
                    By
                  </th>
                  <th scope="col" className={lbTh}>
                    Result
                  </th>
                  <th scope="col" className={lbTh}>
                    <span className="sr-only">Log</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {history.map((h) => (
                  <tr key={h.id} className={lbRow}>
                    <td className={lbTd}>{new Date(h.startedAt).toLocaleString()}</td>
                    <td className={lbTd}>{h.startedByName ?? "Unknown"}</td>
                    <td className={lbTd}>{h.status.replace("_", " ")}</td>
                    <td className={lbTd}>
                      <button type="button" className="text-sm text-brand-600 underline hover:no-underline dark:text-brand-400" onClick={() => setShown(h)}>
                        Show log<span className="sr-only"> of the apply started {new Date(h.startedAt).toLocaleString()}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {shown && !active ? <ApplyLog apply={shown} nodeNames={nodeNames} /> : null}
      </section>
    </section>
  );
}

function ApplyLog({ apply, nodeNames }: { apply: LbApply; nodeNames: Record<string, string> }) {
  if (apply.log.length === 0) return <p className={lbMuted}>The log is empty.</p>;
  return (
    <ol role="log" aria-label="Apply log" className="max-h-80 space-y-1 overflow-y-auto rounded-md border border-slate-300 p-3 font-mono text-xs dark:border-slate-700">
      {apply.log.map((l, i) => (
        <li key={`${l.ts}-${i}`} className="wrap-break-word">
          <span className="text-slate-500 dark:text-slate-400">{new Date(l.ts).toLocaleTimeString()}</span>{" "}
          {l.nodeId ? <span className="font-semibold">{nodeNames[l.nodeId] ?? "node"}: </span> : null}
          {l.message}
        </li>
      ))}
    </ol>
  );
}
