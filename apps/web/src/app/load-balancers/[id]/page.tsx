import { ClusterOverview } from "../_components/overview/cluster-overview";

/** A cluster's overview: its details, nodes (checks, status, configuration) and the differences between them. */
export default async function ClusterOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClusterOverview clusterId={id} />;
}
