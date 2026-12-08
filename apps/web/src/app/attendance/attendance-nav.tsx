"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PERMISSIONS } from "@lampstand/shared";
import { can, useViewer } from "@/components/assets-ui";
import { AlertDots } from "@/components/nav-dropdown";
import { useTabAlerts } from "@/lib/use-tab-alerts";

/** The module's tabs. Counters see Events (where they type numbers) and Cameras; Seats is for whoever may see live numbers; only admins see Floor plans and Settings. */
export function AttendanceNav() {
  const path = usePathname();
  const me = useViewer();
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const counter = can(me, PERMISSIONS.ATTENDANCE_WRITE_ANY);
  const alerts = useTabAlerts("/attendance");
  const tabs = [
    { href: "/attendance", label: "Dashboard", exact: true, show: true, alertTab: undefined as string | undefined },
    { href: "/attendance/events", label: "Events", show: true },
    { href: "/attendance/plans", label: "Floor plans", show: admin },
    { href: "/attendance/seats", label: "Seats", show: true },
    { href: "/attendance/cameras", label: "Cameras", show: counter, alertTab: "cameras" },
    { href: "/attendance/settings", label: "Settings", show: admin },
  ].filter((t) => t.show);
  return (
    <nav aria-label="Attendance" className="mb-6 flex flex-wrap gap-1 border-b border-slate-300 dark:border-slate-700">
      {tabs.map((t) => {
        const on = t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${on ? "border-brand-600 text-brand-700 dark:border-brand-400 dark:text-brand-300" : "border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {t.label}
            {t.alertTab ? <AlertDots alerts={alerts[t.alertTab]} /> : null}
          </Link>
        );
      })}
    </nav>
  );
}
