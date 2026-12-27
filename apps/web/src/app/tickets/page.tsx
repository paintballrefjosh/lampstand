import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { apiFetch, apiJson } from "@/lib/api";
import { pageNumber } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { LifeBuoy, Plus, Settings as SettingsIcon } from "lucide-react";
import { StatusBadge, PriorityBadge } from "./ticket-badges";
import { TicketsTagFilter } from "./tag-filter-island";
import { TicketsListClient } from "./tickets-list-client";
import { SavedViewsBar } from "./saved-views-bar";
import type {
  Ticket,
  TicketSlaMap,
  TicketStatus,
  TicketPriority,
} from "@lampstand/shared";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUSES: TicketStatus[] = ["open", "in_progress", "waiting", "resolved", "closed"];
const PRIORITIES: TicketPriority[] = ["low", "normal", "high", "urgent"];

export default async function TicketsListPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    priority?: string;
    assigned?: string;
    scope?: string;
    q?: string;
    tag?: string;
    page?: string;
  }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  if ((session.user as { mustChangePassword?: boolean }).mustChangePassword) {
    redirect("/change-password");
  }

  const params = await searchParams;
  const me = await apiJson<{
    id: string;
    email: string;
    permissions: string[];
    slaTargets?: TicketSlaMap;
  }>("/api/v1/me").catch(() => null);
  const canSeeAll = me?.permissions.includes("tickets:read:any") ?? false;
  const canAdmin = me?.permissions.includes("tickets:admin") ?? false;
  const slaTargets: TicketSlaMap = me?.slaTargets ?? {
    low: { responseMin: 0, resolutionMin: 0 },
    normal: { responseMin: 0, resolutionMin: 0 },
    high: { responseMin: 0, resolutionMin: 0 },
    urgent: { responseMin: 0, resolutionMin: 0 },
  };
  const scope = params.scope === "all" && canSeeAll ? "all" : "own";

  const qs = new URLSearchParams();
  qs.set("scope", scope);
  if (params.status && (STATUSES as string[]).includes(params.status)) qs.set("status", params.status);
  if (params.priority && (PRIORITIES as string[]).includes(params.priority))
    qs.set("priority", params.priority);
  if (params.assigned === "me" || params.assigned === "unassigned") qs.set("assigned", params.assigned);
  if (params.q) qs.set("q", params.q);
  if (params.tag) qs.set("tag", params.tag);

  const page = pageNumber(params.page);
  const { tickets, total } = await loadTickets(qs, page);
  const lastPage = Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE));
  // Past the end: a kept address, or the last page was emptied by a bulk change.
  if (tickets && page > lastPage) redirect(link({ page: lastPage > 1 ? String(lastPage) : null }));

  // Every filter starts again at the first page: `qs` does not hold the page.
  function link(overrides: Record<string, string | null>) {
    const sp = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(overrides)) {
      if (v === null) sp.delete(k);
      else sp.set(k, v);
    }
    const str = sp.toString();
    return str ? `/tickets?${str}` : "/tickets";
  }

  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-8">
        <header className="mb-4 flex flex-wrap items-center gap-3">
          <PageTitle icon={LifeBuoy}>Tickets</PageTitle>
          <div className="ml-auto flex items-center gap-2">
            {canSeeAll ? (
              <Link
                href="/tickets/canned-replies"
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
              >
                Saved replies
              </Link>
            ) : null}
            {canAdmin ? (
              <Link
                href="/tickets/settings"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
              >
                <SettingsIcon className="h-4 w-4" aria-hidden /> Settings
              </Link>
            ) : null}
            <Link
              href="/tickets/new"
              className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
            >
              <Plus className="h-4 w-4" aria-hidden /> New ticket
            </Link>
          </div>
        </header>

        <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
          <FilterGroup label="Scope">
            {canSeeAll ? (
              <>
                <FilterPill href={link({ scope: "own" })} active={scope === "own"}>
                  My tickets
                </FilterPill>
                <FilterPill href={link({ scope: "all" })} active={scope === "all"}>
                  All
                </FilterPill>
              </>
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400">My tickets</span>
            )}
          </FilterGroup>

          <FilterGroup label="Status">
            <FilterPill href={link({ status: null })} active={!params.status}>
              Any
            </FilterPill>
            {STATUSES.map((s) => (
              <FilterPill key={s} href={link({ status: s })} active={params.status === s}>
                <StatusBadge status={s} />
              </FilterPill>
            ))}
          </FilterGroup>

          <FilterGroup label="Priority">
            <FilterPill href={link({ priority: null })} active={!params.priority}>
              Any
            </FilterPill>
            {PRIORITIES.map((p) => (
              <FilterPill key={p} href={link({ priority: p })} active={params.priority === p}>
                <PriorityBadge priority={p} />
              </FilterPill>
            ))}
          </FilterGroup>

          {canSeeAll ? (
            <FilterGroup label="Assigned">
              <FilterPill href={link({ assigned: null })} active={!params.assigned}>
                Any
              </FilterPill>
              <FilterPill href={link({ assigned: "me" })} active={params.assigned === "me"}>
                Me
              </FilterPill>
              <FilterPill
                href={link({ assigned: "unassigned" })}
                active={params.assigned === "unassigned"}
              >
                Unassigned
              </FilterPill>
            </FilterGroup>
          ) : null}
        </div>

        <TicketsTagFilter />

        <div className="mb-4">
          <SavedViewsBar resourceType="ticket" />
        </div>

        {tickets ? (
          <>
            {/* A new page or filter starts with nothing ticked: a bulk action must not reach tickets that are out of sight. */}
            <TicketsListClient key={`${qs}|${page}`} tickets={tickets} slaTargets={slaTargets} canAdmin={canAdmin} />
            {total && total > PAGE_SIZE ? (
              <Pager
                label="Ticket pages"
                summary={`${(page - 1) * PAGE_SIZE + 1} to ${(page - 1) * PAGE_SIZE + tickets.length} of ${total} tickets`}
                previous={page > 1 ? link({ page: page > 2 ? String(page - 1) : null }) : null}
                next={page < lastPage ? link({ page: String(page + 1) }) : null}
              />
            ) : null}
          </>
        ) : (
          <p
            role="alert"
            className="rounded-md border border-rose-300 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-700 dark:bg-rose-900/30 dark:text-rose-300"
          >
            The tickets could not be loaded. Reload the page to try again.
          </p>
        )}
      </main>
    </>
  );
}

/** One page of tickets and how many match in all; `tickets` is null when they could not be read. */
async function loadTickets(filters: URLSearchParams, page: number): Promise<{ tickets: Ticket[] | null; total: number | null }> {
  const sp = new URLSearchParams(filters);
  const tag = sp.get("tag");
  sp.delete("tag");
  if (tag) sp.set("tagId", tag);
  sp.set("limit", String(PAGE_SIZE));
  sp.set("offset", String((page - 1) * PAGE_SIZE));
  try {
    const res = await apiFetch(`/api/v1/tickets?${sp}`);
    if (!res.ok) return { tickets: null, total: null };
    return { tickets: (await res.json()) as Ticket[], total: Number(res.headers.get("x-total-count") ?? 0) };
  } catch {
    return { tickets: null, total: null };
  }
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</span>
      {children}
    </div>
  );
}

function FilterPill({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={`rounded-md border px-2 py-0.5 text-xs ${
        active
          ? "border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-700/20 dark:text-brand-300"
          : "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
      }`}
    >
      {children}
    </Link>
  );
}
