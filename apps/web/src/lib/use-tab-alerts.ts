"use client";

import { useCallback, useEffect, useState } from "react";
import type { AlertCounts, AlertPage } from "@/components/nav-dropdown";
import { usePoll } from "./use-poll";

/** Window event the top-bar menu dispatches after a dismiss or restore, so a tab row's badges follow at once. */
export const NAV_ALERTS_CHANGED = "lampstand:nav-alerts-changed";

const POLL_MS = 30_000;

/**
 * What a module's menu alerts say about each of its tabs, for the dots on a tab row (see "Menu alerts" in
 * .claude/rules/ui.md). `href` is the page address of the module's alert source; the answer is keyed by the `tab` each
 * alert carries, and dismissed alerts are left out, as in the menu. An alert with no `tab` belongs to no tab.
 */
export function useTabAlerts(href: string): Record<string, AlertCounts> {
  const [counts, setCounts] = useState<Record<string, AlertCounts>>({});
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/nav-alerts", { cache: "no-store" });
      if (!res.ok) return;
      const page = ((await res.json()) as Record<string, AlertPage>)[href];
      const next: Record<string, AlertCounts> = {};
      for (const item of page?.items ?? []) {
        if (item.dismissed || !item.tab) continue;
        const c = (next[item.tab] ??= { notice: 0, warning: 0, critical: 0 });
        c[item.severity] = (c[item.severity] ?? 0) + 1;
      }
      setCounts(next);
    } catch {
      // Keep the last answer; the next turn tries again.
    }
  }, [href]);
  usePoll(load, POLL_MS);
  useEffect(() => {
    const onChange = () => void load();
    window.addEventListener(NAV_ALERTS_CHANGED, onChange);
    return () => window.removeEventListener(NAV_ALERTS_CHANGED, onChange);
  }, [load]);
  return counts;
}
