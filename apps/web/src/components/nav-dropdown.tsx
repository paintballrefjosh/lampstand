"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentType, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";

type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

export interface NavDropdownItem {
  href: string;
  label: string;
  Icon?: IconType;
  /** Mark "Soon" / disabled items. Rendered with muted styling and no link. */
  disabled?: boolean;
  /** Optional small badge text shown to the right of the label. */
  badge?: string;
  /** What the page reports (see apps/api/src/nav-alerts): counts for the dots, the list for the open menu. */
  alerts?: AlertPage;
}

export interface AlertCounts {
  /** Updates waiting and the like: a blue circle. Absent from an answer of an older API. */
  notice?: number;
  warning: number;
  critical: number;
}

export interface AlertItem {
  id: string;
  severity: "notice" | "warning" | "critical";
  text: string;
  dismissible: boolean;
  dismissed: boolean;
  /** The tab of the page's own tab row this belongs to (see `useTabAlerts`). */
  tab?: string;
}

export interface AlertPage extends AlertCounts {
  items: AlertItem[];
}

/**
 * Up to two colored circles: critical (red) and warning (amber), each holding its count. The counts are spelled out
 * for screen readers, since the color and the bare number say little alone.
 */
export function AlertDots({ alerts, className = "" }: { alerts?: AlertCounts; className?: string }) {
  if (!alerts || (alerts.critical <= 0 && alerts.warning <= 0 && (alerts.notice ?? 0) <= 0)) return null;
  const dot = "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-semibold leading-none";
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      {alerts.critical > 0 ? (
        <span className={`${dot} bg-rose-700 text-white`} data-alert="critical">
          <span aria-hidden>{alerts.critical > 99 ? "99+" : alerts.critical}</span>
          <span className="sr-only">{alerts.critical} critical {alerts.critical === 1 ? "alert" : "alerts"}</span>
        </span>
      ) : null}
      {alerts.warning > 0 ? (
        <span className={`${dot} bg-amber-400 text-slate-900`} data-alert="warning">
          <span aria-hidden>{alerts.warning > 99 ? "99+" : alerts.warning}</span>
          <span className="sr-only">{alerts.warning} warning {alerts.warning === 1 ? "alert" : "alerts"}</span>
        </span>
      ) : null}
      {(alerts.notice ?? 0) > 0 ? (
        <span className={`${dot} bg-blue-700 text-white`} data-alert="notice">
          <span aria-hidden>{alerts.notice! > 99 ? "99+" : alerts.notice}</span>
          <span className="sr-only">{alerts.notice} {alerts.notice === 1 ? "notice" : "notices"}</span>
        </span>
      ) : null}
    </span>
  );
}

/** The sum over a menu's entries, for the dots on its trigger. */
export function sumAlerts(items: NavDropdownEntry[]): AlertCounts {
  const total = { notice: 0, warning: 0, critical: 0 };
  for (const i of items) {
    if ("header" in i || !i.alerts) continue;
    total.notice += i.alerts.notice ?? 0;
    total.warning += i.alerts.warning;
    total.critical += i.alerts.critical;
  }
  return total;
}

/**
 * Hover and focus state for an alert popover. It stays open for a moment after the pointer leaves, so the pointer can
 * travel into the popover to reach a Dismiss button, and while keyboard focus is anywhere inside `container`. Focus that
 * came from a mouse press does not count (`:focus-visible`): pressing a menu's button focuses it, which used to flash
 * every alert before the menu opened and leave them on screen after it closed.
 *
 * `blocked` is true while the popover may not be drawn (the menu is open, nothing to list). Whatever would have shown it is
 * then forgotten, so it does not come back by itself afterwards: a popover that is taken away never gets its mouseleave.
 */
function useAlertTip(blocked: boolean) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const reset = () => {
    window.clearTimeout(timer.current);
    setHover(false);
    setFocus(false);
  };
  const wanted = hover || focus;
  useEffect(() => {
    if (blocked && wanted) reset();
  }, [blocked, wanted]);
  const bind = {
    onMouseEnter: () => {
      window.clearTimeout(timer.current);
      setHover(true);
    },
    onMouseLeave: () => {
      timer.current = window.setTimeout(() => setHover(false), 200);
    },
  };
  const container = {
    onFocus: (e: FocusEvent<HTMLElement>) => setFocus(e.target.matches(":focus-visible")),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocus(false);
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === "Escape") reset();
    },
  };
  return { show: wanted && !blocked, bind, container };
}

/** One page's alerts: the text on one line where it fits, and a button to dismiss it (or bring it back) when it may be. */
function AlertRows({
  items,
  onDismiss,
  onRestore,
}: {
  items: AlertItem[];
  onDismiss?: (id: string) => void;
  onRestore?: (id: string) => void;
}) {
  return (
    <>
      {items.map((a) => (
        <div key={a.id} className={`flex items-start gap-2 text-sm ${a.dismissed ? "text-slate-500 dark:text-slate-400" : "text-slate-800 dark:text-slate-100"}`}>
          <span
            aria-hidden
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.dismissed ? "bg-slate-300 dark:bg-slate-600" : a.severity === "critical" ? "bg-rose-700" : a.severity === "notice" ? "bg-blue-700" : "bg-amber-400"}`}
          />
          <span className={`min-w-0 flex-1 wrap-break-word ${a.dismissed ? "line-through" : ""}`}>
            <span className="sr-only">{a.severity === "critical" ? "Critical: " : a.severity === "notice" ? "Notice: " : "Warning: "}</span>
            {a.text}
          </span>
          {a.dismissible && (a.dismissed ? onRestore : onDismiss) ? (
            <button
              type="button"
              onClick={() => (a.dismissed ? onRestore : onDismiss)?.(a.id)}
              aria-label={`${a.dismissed ? "Show again" : "Dismiss"}: ${a.text}`}
              className="shrink-0 rounded-sm px-1 text-xs text-blue-700 underline hover:bg-slate-100 dark:text-blue-300 dark:hover:bg-slate-800"
            >
              {a.dismissed ? "Undo" : "Dismiss"}
            </button>
          ) : null}
        </div>
      ))}
    </>
  );
}

/** The popover box. Wide, so one alert is one line rather than a column of broken words; narrower only on a small screen. */
function AlertPopover({
  groups,
  onDismiss,
  onRestore,
  bind,
}: {
  groups: { label: string; items: AlertItem[] }[];
  onDismiss?: (id: string) => void;
  onRestore?: (id: string) => void;
  bind: ReturnType<typeof useAlertTip>["bind"];
}) {
  return (
    <div
      {...bind}
      className="fx-solid w-136 max-w-[calc(100vw-1rem)] space-y-2 rounded-md border border-slate-300 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900"
    >
      {groups.map((g) => (
        <div key={g.label} role="group" aria-label={`Alerts on ${g.label}`} className="space-y-1">
          {groups.length > 1 ? <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{g.label}</div> : null}
          <AlertRows items={g.items} onDismiss={onDismiss} onRestore={onRestore} />
        </div>
      ))}
    </div>
  );
}

/** A non-clickable group heading that visually splits a long dropdown. */
export interface NavDropdownHeader {
  header: string;
}

export type NavDropdownEntry = NavDropdownItem | NavDropdownHeader;

function isHeader(e: NavDropdownEntry): e is NavDropdownHeader {
  return "header" in e;
}

/**
 * Accessible click-to-open dropdown for the topbar. Closes on Esc, outside
 * click, and any link click. We deliberately don't open on hover — mouse
 * users get less surprise, touch users get parity. Hover only adds a color
 * affordance to the trigger.
 */
/**
 * Visual tone for the trigger button. "default" matches every other top-nav
 * dropdown; "accent" uses brand colors to flag elevated/admin-only menus
 * so they stand out from the regular nav (only admins see them anyway,
 * since the parent gates by permission).
 */
export type NavDropdownTone = "default" | "accent";

export function NavDropdown({
  label,
  Icon,
  items,
  align = "left",
  tone = "default",
  onDismiss,
  onRestore,
}: {
  label: string;
  Icon?: IconType;
  items: NavDropdownEntry[];
  /** Which side of the trigger the dropdown anchors to. */
  align?: "left" | "right";
  tone?: NavDropdownTone;
  /** Dismiss or bring back one alert of an entry, for this person. */
  onDismiss?: (id: string) => void;
  onRestore?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tipGroups = items
    .filter((i): i is NavDropdownItem => !isHeader(i) && !!i.alerts && i.alerts.items.length > 0)
    .map((i) => ({ label: i.label, items: i.alerts!.items }));
  const sums = sumAlerts(items);
  const hasLive = sums.critical + sums.warning + (sums.notice ?? 0) > 0;
  const tip = useAlertTip(open || !hasLive);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Resolve trigger classes per tone. Accent variant has its own border +
  // brand-tinted background so it pops next to the muted default triggers.
  const triggerBase = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm transition";
  const triggerByTone: Record<NavDropdownTone, { base: string; open: string; icon: string }> = {
    default: {
      base: "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white",
      open: "bg-slate-100 dark:bg-slate-800",
      icon: "",
    },
    accent: {
      // Blue text/icon flags this as elevated without an outline; matches
      // the default dropdowns' minimal chrome but reads as distinct at a
      // glance.
      base: "text-blue-700 hover:text-blue-800 hover:bg-blue-50 dark:text-blue-300 dark:hover:text-blue-200 dark:hover:bg-blue-900/30",
      open: "bg-blue-50 dark:bg-blue-900/30",
      icon: "text-blue-700 dark:text-blue-300",
    },
  };
  const t = triggerByTone[tone];

  return (
    <div ref={wrapRef} className="relative" {...tip.container}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${triggerBase} ${t.base} ${open ? t.open : ""}`}
      >
        {Icon ? <Icon className={`h-4 w-4 ${t.icon}`} aria-hidden /> : null}
        <span>{label}</span>
        <span {...tip.bind}>
          <AlertDots alerts={sumAlerts(items)} />
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {tip.show && tipGroups.length > 0 ? (
        <div className={`absolute top-full z-50 pt-1 ${align === "right" ? "right-0" : "left-0"}`}>
          <AlertPopover groups={tipGroups} onDismiss={onDismiss} onRestore={onRestore} bind={tip.bind} />
        </div>
      ) : null}

      {open ? (
        <div
          role="menu"
          className={`fx-solid absolute z-50 mt-1 min-w-56 rounded-md border border-slate-300 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900 ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {items.map((item, idx) =>
            isHeader(item) ? (
              <DropdownHeader key={`h-${item.header}`} label={item.header} first={idx === 0} />
            ) : item.disabled ? (
              <DropdownDisabledItem key={item.label} item={item} />
            ) : (
              <DropdownLinkItem
                key={item.label}
                item={item}
                onNavigate={() => setOpen(false)}
                align={align}
                onDismiss={onDismiss}
                onRestore={onRestore}
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function DropdownLinkItem({
  item,
  onNavigate,
  align,
  onDismiss,
  onRestore,
}: {
  item: NavDropdownItem;
  onNavigate: () => void;
  align: "left" | "right";
  onDismiss?: (id: string) => void;
  onRestore?: (id: string) => void;
}) {
  const items = item.alerts?.items ?? [];
  const tip = useAlertTip(items.length === 0);
  const dismissed = items.filter((a) => a.dismissed).length;
  return (
    <div className="relative" {...tip.container}>
      <DropdownLink item={item} onNavigate={onNavigate} bind={tip.bind} dismissedCount={dismissed} />
      {tip.show ? (
        <div className={`absolute top-0 z-50 ${align === "right" ? "right-full pr-1" : "left-full pl-1"}`}>
          <AlertPopover groups={[{ label: item.label, items }]} onDismiss={onDismiss} onRestore={onRestore} bind={tip.bind} />
        </div>
      ) : null}
    </div>
  );
}

function DropdownLink({
  item,
  onNavigate,
  bind,
  dismissedCount,
}: {
  item: NavDropdownItem;
  onNavigate: () => void;
  bind: ReturnType<typeof useAlertTip>["bind"];
  dismissedCount: number;
}) {
  const live = !!item.alerts && item.alerts.critical + item.alerts.warning + (item.alerts.notice ?? 0) > 0;
  return (
    <Link
      role="menuitem"
      href={item.href}
      onClick={onNavigate}
      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
    >
      {item.Icon ? <item.Icon className="h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden /> : null}
      <span className="flex-1 truncate">{item.label}</span>
      <span {...bind}>
        {live ? (
          <AlertDots alerts={item.alerts} />
        ) : dismissedCount > 0 ? (
          <span className="text-[10px] text-slate-500 dark:text-slate-400">{dismissedCount} dismissed</span>
        ) : null}
      </span>
      {item.badge ? (
        <span className="rounded-sm bg-slate-200 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-700 dark:bg-slate-700 dark:text-slate-200">
          {item.badge}
        </span>
      ) : null}
    </Link>
  );
}

function DropdownHeader({ label, first }: { label: string; first: boolean }) {
  return (
    <div
      className={`px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 ${
        first ? "" : "mt-1 border-t border-slate-100 dark:border-slate-800"
      }`}
    >
      {label}
    </div>
  );
}

function DropdownDisabledItem({ item }: { item: NavDropdownItem }) {
  return (
    <div
      role="menuitem"
      aria-disabled="true"
      title={item.badge ?? "Coming soon"}
      className="flex cursor-not-allowed items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-slate-500 dark:text-slate-400"
    >
      {item.Icon ? <item.Icon className="h-4 w-4" aria-hidden /> : null}
      <span className="flex-1 truncate">{item.label}</span>
      <span className="rounded-sm bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        {item.badge ?? "Soon"}
      </span>
    </div>
  );
}
