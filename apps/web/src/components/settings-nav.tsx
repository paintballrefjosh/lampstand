"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
}

/**
 * Side-by-side links between a module's settings pages (General, Security settings ...).
 * `tabs` draws them as a tab row on a rule, for the sections of one page; the default is a row of buttons.
 */
export function SettingsNav({ label, items, variant = "buttons" }: { label: string; items: NavItem[]; variant?: "buttons" | "tabs" }) {
  const p = usePathname();
  const tabs = variant === "tabs";
  const look = (active: boolean) => {
    if (tabs) {
      return `-mb-px border-b-2 px-3 py-2 ${active ? "border-brand-600 font-medium text-brand-700 dark:border-brand-400 dark:text-brand-300" : "border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"}`;
    }
    return `rounded-md px-3 py-1.5 ${active ? "bg-brand-600 text-white" : "border border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"}`;
  };
  return (
    <nav aria-label={label} className={`flex flex-wrap text-sm ${tabs ? "gap-1 border-b border-slate-300 dark:border-slate-800" : "gap-2"}`}>
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={p === i.href ? "page" : undefined}
          className={`inline-flex min-h-[32px] items-center ${look(p === i.href)}`}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
