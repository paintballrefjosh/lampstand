import { redirect } from "next/navigation";
import { PERMISSIONS } from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { viewerPermissions } from "@/lib/load-module-settings";
import { AdoptClient } from "../../_components/adopt/adopt-client";

export const dynamic = "force-dynamic";

/** Adoption: taking existing HAProxy backends and routes under management. Needs the admin tier (loadbalancers:admin). */
export default async function AdoptPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const { id } = await params;
  const perms = await viewerPermissions();
  return <AdoptClient clusterId={id} canChange={perms.has(PERMISSIONS.LOADBALANCERS_ADMIN)} />;
}
