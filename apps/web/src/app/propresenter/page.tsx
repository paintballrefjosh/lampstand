import Link from "next/link";
import { redirect } from "next/navigation";
import { Presentation, Settings as SettingsIcon } from "lucide-react";
import { auth } from "@/lib/auth";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { viewerPermissions } from "@/lib/load-module-settings";
import type { ProPresenterMachineInfo } from "@lampstand/shared";
import { apiFetch } from "@/lib/api";
import { PropresenterClient } from "./propresenter-client";

export const dynamic = "force-dynamic";

/** `?machine=<id>` chooses the computer, so a room's own page can be bookmarked. */
export default async function PropresenterPage({ searchParams }: { searchParams: Promise<{ machine?: string | string[] }> }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const canAdmin = (await viewerPermissions()).has("propresenter:admin");
  const res = await apiFetch("/api/v1/propresenter/machines").catch(() => null);
  const machines = res?.ok ? ((await res.json()) as ProPresenterMachineInfo[]) : null;
  const wanted = (await searchParams).machine;
  const machine = machines?.find((m) => m.id === wanted) ?? machines?.[0];
  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-8">
        <header className="mb-4 flex flex-wrap items-center gap-3">
          <PageTitle icon={Presentation}>ProPresenter</PageTitle>
          {canAdmin ? (
            <Link
              href="/propresenter/settings"
              className="ml-auto inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            >
              <SettingsIcon className="h-4 w-4" aria-hidden /> Settings
            </Link>
          ) : null}
        </header>
        {machines && machines.length > 1 ? (
          <nav aria-label="ProPresenter computers" className="mb-4 flex flex-wrap gap-2">
            {machines.map((m) => (
              <Link
                key={m.id}
                href={`/propresenter?machine=${m.id}`}
                aria-current={m.id === machine?.id ? "page" : undefined}
                className={`rounded-md border px-4 py-2 text-sm ${m.id === machine?.id ? "border-brand-600 bg-brand-600 font-medium text-white" : "border-slate-300 bg-white hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:hover:bg-slate-800"}`}
              >
                {m.name}
                {m.locationName && m.locationName !== m.name ? <span className="block text-xs">{m.locationName}</span> : null}
              </Link>
            ))}
          </nav>
        ) : null}
        {machine ? (
          // Another computer starts afresh, with its controls locked.
          <PropresenterClient key={machine.id} machine={{ id: machine.id, name: machine.name }} several={machines!.length > 1} canControl={canAdmin} />
        ) : (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
            {machines === null ? (
              "The list of ProPresenter computers could not be read. Reload the page to try again."
            ) : canAdmin ? (
              <>
                No ProPresenter is set up yet. Add one in{" "}
                <Link className="underline" href="/propresenter/settings">
                  Settings
                </Link>
                .
              </>
            ) : (
              "No ProPresenter is set up yet. A ProPresenter admin can add one."
            )}
          </p>
        )}
      </main>
    </>
  );
}
