import type { ReactNode } from "react";
import { ClusterChrome } from "../_components/cluster-tabs";

/** A cluster's pages: its name and the section tabs above each of them. */
export default async function ClusterLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClusterChrome clusterId={id}>{children}</ClusterChrome>;
}
