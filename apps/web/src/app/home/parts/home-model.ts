import { BookOpen, ListChecks, StickyNote, Ticket, type LucideIcon } from "lucide-react";
import { formatTimeInZone, type HomeSnapshot, type NextService, type SystemsHealth } from "@lampstand/shared";

/** What several looks say about the same snapshot, so they cannot disagree. Presentation only. */

export const GREETING = { morning: "Good morning", afternoon: "Good afternoon", evening: "Good evening" } as const;

const CREATE: { module: string; href: string; label: string; Icon: LucideIcon }[] = [
  { module: "tickets", href: "/tickets/new", label: "New ticket", Icon: Ticket },
  { module: "wiki", href: "/wiki/new", label: "New wiki page", Icon: BookOpen },
  { module: "notes", href: "/notes", label: "New note", Icon: StickyNote },
  { module: "checklists", href: "/checklists", label: "Checklists", Icon: ListChecks },
];

export const createShortcuts = (access: Record<string, unknown>) => CREATE.filter((c) => access[c.module] !== undefined);

export interface RecentItem {
  id: string;
  kind: "Wiki" | "Note";
  title: string;
  href: string;
  at: string;
}

export function recentItems(snapshot: HomeSnapshot, limit = 4): RecentItem[] {
  const items: RecentItem[] = [];
  if (snapshot.wiki.state === "ok") for (const w of snapshot.wiki.data.recent) items.push({ id: `w-${w.id}`, kind: "Wiki", title: w.title, href: w.href, at: w.updatedAt });
  if (snapshot.notes.state === "ok") for (const n of snapshot.notes.data.recent) items.push({ id: `n-${n.id}`, kind: "Note", title: n.title, href: n.href, at: n.updatedAt });
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

export type Area = SystemsHealth["areas"][number];

export function areaText(a: Area): string {
  if (a.state !== "ok") return a.note ?? (a.state === "unconfigured" ? "Not set up" : "Unavailable");
  if (a.down > 0) return `${a.down} down`;
  return a.total > 0 ? `${a.up} up` : (a.note ?? "Nothing monitored");
}

export function visibleAreas(snapshot: HomeSnapshot): Area[] {
  return snapshot.systems.state === "ok" ? snapshot.systems.data.areas.filter((a) => a.state !== "forbidden") : [];
}

/** "9:00 am and 11:00 am": the service times, else the start time. */
export function serviceTimes(svc: NextService, timezone: string): string {
  const times = svc.times.filter((t) => t.kind === "service" && t.startsAt).map((t) => formatTimeInZone(new Date(t.startsAt as string), timezone));
  if (times.length > 1) return `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`;
  return times[0] ?? (svc.startsAt ? formatTimeInZone(new Date(svc.startsAt), timezone) : "");
}

/** Why there is no service to show, or null when the block should be left out entirely. */
export function serviceMissing(snapshot: HomeSnapshot): string | null {
  const sec = snapshot.service;
  if (sec.state === "ok" || sec.state === "forbidden" || (sec.state === "unavailable" && sec.reason === "no upcoming service")) return null;
  return sec.state === "unconfigured" ? "Planning Center isn't set up." : "Planning Center can't be reached right now.";
}
