import { redirect } from "next/navigation";
import { ArrowUpCircle } from "lucide-react";
import type { UpdateStatus } from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { apiJson } from "@/lib/api";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { UpdatesView } from "./updates-view";

export const dynamic = "force-dynamic";

export default async function UpdatesPage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");

  let status: UpdateStatus | null = null;
  let error: string | null = null;
  try {
    status = await apiJson<UpdateStatus>("/api/v1/admin/updates");
  } catch (e) {
    error = (e as Error).message;
  }

  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-10">
        <PageTitle icon={ArrowUpCircle}>Updates</PageTitle>
        <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-400">
          Whether a newer version has been published, what it changes, and, where the server allows it, installing it.
        </p>
        {error || !status ? (
          <p className="mt-6 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-300">
            {error?.includes("403") ? "You need the site admin permission to see updates." : (error ?? "No data.")}
          </p>
        ) : (
          <div className="mt-6">
            <UpdatesView initial={status} />
          </div>
        )}
      </main>
    </>
  );
}
