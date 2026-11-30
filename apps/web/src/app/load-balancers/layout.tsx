import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { TopBar } from "@/components/topbar";
import { MonitoringBackdrop } from "@/components/monitoring-backdrop";
import { RequireModule } from "@/components/require-module";

export const dynamic = "force-dynamic";

/**
 * Load balancers (the `loadbalancers` module, docs/load-balancers.md). Each page draws its own title. Shares the
 * Monitoring section's backdrop, like Livestreams, so the pages sit over the same ambient field.
 */
export default async function LoadBalancersLayout({ children }: { children: ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  return (
    <RequireModule module="loadbalancers">
      <div>
        <MonitoringBackdrop />
        <div className="fx-surface">
          <TopBar />
          <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
        </div>
      </div>
    </RequireModule>
  );
}
