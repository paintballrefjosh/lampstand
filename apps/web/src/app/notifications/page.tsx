import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { apiJson } from "@/lib/api";
import { TopBar } from "@/components/topbar";
import { PageTitle } from "@/components/page-title";
import { Bell, Settings } from "lucide-react";
import type { Notification } from "@lampstand/shared";
import { NotificationsPanel } from "./notifications-panel";

export const dynamic = "force-dynamic";

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ unread?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  if ((session.user as { mustChangePassword?: boolean }).mustChangePassword) {
    redirect("/change-password");
  }
  const params = await searchParams;
  const unread = params.unread === "true";
  const items = await apiJson<Notification[]>(
    `/api/v1/notifications?limit=100${unread ? "&unread=true" : ""}`,
  ).catch(() => [] as Notification[]);

  return (
    <>
      <TopBar />
      <main className="mx-auto max-w-6xl px-4 py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <PageTitle icon={Bell}>Notifications</PageTitle>
          <Link
            href="/me?tab=notifications"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Settings className="h-4 w-4" aria-hidden /> Settings
          </Link>
        </div>
        <NotificationsPanel initial={items} initialUnreadOnly={unread} />
      </main>
    </>
  );
}
