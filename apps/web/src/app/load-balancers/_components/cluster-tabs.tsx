"use client";

import { trimTrailingSlashes } from "@lampstand/shared";
import { useCallback, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, Split } from "lucide-react";
import type { LbCluster } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { GoneNotice } from "@/components/gone-notice";
import { usePoll } from "@/lib/use-poll";
import { useTabAlerts } from "@/lib/use-tab-alerts";
import { AlertDots } from "@/components/nav-dropdown";
import { loadJson, readProblem, type Loaded } from "./overview/api";

/** The sections of one cluster, in order. `href` is relative to the cluster's page. */
const TABS = [
  { href: "", label: "Overview", alert: "overview" },
  { href: "/routing", label: "Routing" },
  { href: "/certificates", label: "Certificates", alert: "certificates" },
  { href: "/adopt", label: "Adopt" },
] as const;

const ALERT_TAB_OF = (t: (typeof TABS)[number]): string | null => ("alert" in t ? t.alert : null);

/**
 * The header and section tabs shared by every page of one cluster (`[id]/layout.tsx`). The name is read again every
 * minute so a rename shows without a reload. A missing cluster gets the "no longer exists" notice.
 */
export function ClusterChrome({ clusterId, children }: { clusterId: string; children: ReactNode }) {
  const pathname = usePathname();
  const base = `/load-balancers/${clusterId}`;
  const alerts = useTabAlerts("/load-balancers");
  const [res, setRes] = useState<Loaded<LbCluster> | null>(null);
  const load = useCallback(async () => setRes(await loadJson<LbCluster>(`/api/load-balancers/clusters/${clusterId}`)), [clusterId]);
  usePoll(load, 60_000);

  if (res?.kind === "error" && res.status === 404) {
    return <GoneNotice what="cluster" backHref="/load-balancers" backLabel="All clusters" />;
  }

  const active = (href: string) => {
    const here = trimTrailingSlashes(pathname);
    if (href === "") return here === base;
    return here === `${base}${href}` || here.startsWith(`${base}${href}/`);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href="/load-balancers" className="inline-flex items-center gap-1 text-sm text-brand-600 hover:underline dark:text-brand-400">
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" /> All clusters
        </Link>
        <PageTitle icon={Split}>{res?.kind === "ok" ? res.data.name : "Cluster"}</PageTitle>
        {res?.kind === "error" ? (
          <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
            {readProblem(res)}
          </p>
        ) : null}
      </div>
      <nav aria-label="Cluster sections" className="overflow-x-auto overflow-y-hidden border-b border-slate-300 dark:border-slate-800">
        <ul className="flex min-w-max gap-1 pb-px">
          {TABS.map((t) => {
            const isActive = active(t.href);
            return (
              <li key={t.label}>
                <Link
                  href={`${base}${t.href}`}
                  aria-current={isActive ? "page" : undefined}
                  className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${
                    isActive
                      ? "border-brand-600 font-medium text-brand-700 dark:border-brand-400 dark:text-brand-300"
                      : "border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  {t.label}
                  {ALERT_TAB_OF(t) ? <AlertDots alerts={alerts[`${clusterId}/${ALERT_TAB_OF(t)}`]} /> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {children}
    </div>
  );
}
