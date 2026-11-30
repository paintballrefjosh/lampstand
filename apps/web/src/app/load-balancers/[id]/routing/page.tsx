import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { viewerPermissions } from "@/lib/load-module-settings";
import { PERMISSIONS } from "@lampstand/shared";
import { RoutingClient } from "../../_components/routing/routing-client";

export const dynamic = "force-dynamic";

/**
 * Routing for one cluster: backends, endpoints, the review and apply. Changes need the module's admin tier
 * (loadbalancers:admin); moving a server between ready, drain and maintenance needs operate (moderator), which an admin also has.
 */
export default async function RoutingPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const { id } = await params;
  const perms = await viewerPermissions();
  const canChange = perms.has(PERMISSIONS.LOADBALANCERS_ADMIN);
  const canOperate = canChange || perms.has(PERMISSIONS.LOADBALANCERS_OPERATE);
  return <RoutingClient clusterId={id} canChange={canChange} canOperate={canOperate} />;
}
