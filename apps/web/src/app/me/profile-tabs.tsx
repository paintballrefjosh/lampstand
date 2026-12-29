"use client";

import type { MouseEvent, ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export const PROFILE_TABS = [
  { id: "account", label: "Account" },
  { id: "display", label: "Display" },
  { id: "notifications", label: "Notifications" },
  { id: "security", label: "Security" },
] as const;

export type ProfileTabId = (typeof PROFILE_TABS)[number]["id"];

/**
 * The tab row of the profile page. The open tab is in the address (`?tab=`), so it can be linked to and survives a reload.
 * Every panel stays mounted and only the others are hidden: a half-filled form is still there on coming back, and switching
 * reads nothing from the server.
 */
export function ProfileTabs({ panels }: { panels: Record<ProfileTabId, ReactNode> }) {
  const pathname = usePathname();
  const asked = useSearchParams().get("tab");
  const active = PROFILE_TABS.find((t) => t.id === asked)?.id ?? "account";

  function open(e: MouseEvent, href: string) {
    // A modified click keeps its usual meaning (new tab, new window).
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    window.history.pushState(null, "", href);
  }

  return (
    <>
      <nav aria-label="Profile sections" className="mt-6 overflow-x-auto overflow-y-hidden border-b border-slate-300 dark:border-slate-800">
        <ul className="flex min-w-max gap-1 pb-px">
          {PROFILE_TABS.map((t) => {
            const isActive = t.id === active;
            const href = t.id === "account" ? pathname : `${pathname}?tab=${t.id}`;
            return (
              <li key={t.id}>
                <a
                  href={href}
                  onClick={(e) => open(e, href)}
                  aria-current={isActive ? "page" : undefined}
                  className={`-mb-px inline-flex items-center border-b-2 px-3 py-2 text-sm ${
                    isActive
                      ? "border-brand-600 font-medium text-brand-700 dark:border-brand-400 dark:text-brand-300"
                      : "border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  {t.label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {PROFILE_TABS.map((t) => (
        <div key={t.id} hidden={t.id !== active} className="mt-6 space-y-6">
          {panels[t.id]}
        </div>
      ))}
    </>
  );
}
