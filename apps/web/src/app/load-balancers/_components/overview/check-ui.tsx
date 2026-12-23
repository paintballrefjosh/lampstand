import { CircleAlert, CircleCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import type { LbCheckStatus } from "@lampstand/shared";

export const CHECK_LABEL: Record<LbCheckStatus, string> = { ok: "OK", warn: "Warning", fail: "Failed" };

const CHECK_ICON: Record<LbCheckStatus, LucideIcon> = { ok: CircleCheck, warn: TriangleAlert, fail: CircleAlert };

const CHECK_CLS: Record<LbCheckStatus, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200",
  warn: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
  fail: "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200",
};

/** A check's result. The word says the status too, so color is never the only signal. */
export function CheckChip({ status }: { status: LbCheckStatus }) {
  const Icon = CHECK_ICON[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs font-medium ${CHECK_CLS[status]}`}>
      <Icon aria-hidden className="h-3.5 w-3.5" />
      {CHECK_LABEL[status]}
    </span>
  );
}

const CHECK_KEY_LABEL: Record<string, string> = {
  connection: "Connection",
  certificate: "Certificate",
  credentials: "Credentials",
  haproxy_version: "HAProxy version",
  api_version: "Data Plane API version",
  runtime: "Runtime socket",
  storage: "Certificate and map storage",
  cluster_versions: "Versions across the cluster",
  reload: "Last reload",
};

export function checkKeyLabel(key: string): string {
  return CHECK_KEY_LABEL[key] ?? key;
}

/** Shown beside a failing or warning node, next to its check results. */
export const GUIDE_HREF = "/load-balancers/guide";
