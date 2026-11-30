import { redirect } from "next/navigation";
import { PERMISSIONS } from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { viewerPermissions } from "@/lib/load-module-settings";
import { CertificatesClient } from "../../_components/certificates/certificates-client";

export const dynamic = "force-dynamic";

/** Certificates of one cluster. Requesting, renewing and deleting need the admin tier (loadbalancers:admin). */
export default async function CertificatesPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const { id } = await params;
  const perms = await viewerPermissions();
  return <CertificatesClient clusterId={id} canChange={perms.has(PERMISSIONS.LOADBALANCERS_ADMIN)} />;
}
