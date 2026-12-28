import type { LbServer } from "@lampstand/shared";
import { searchDocId, type SearchDoc } from "../../search/search-types";

/**
 * Search documents for load balancers (docs/load-balancers.md, phase 4). Built from the database rows, so any node can rebuild
 * them. Gated in the query on loadbalancers:read:any (search.service.ts), never at index time. Nothing secret goes in: no
 * passwords, no node addresses, no certificate or key material.
 */

export interface LbClusterSearchRow {
  id: string;
  name: string;
  virtualIp: string;
  publicAddress: string;
  notes: string;
  updatedAt: Date;
}

export interface LbBackendSearchRow {
  id: string;
  clusterId: string;
  clusterName: string;
  name: string;
  servers: LbServer[];
  updatedAt: Date;
}

export interface LbEndpointSearchRow {
  id: string;
  clusterId: string;
  clusterName: string;
  domain: string;
  aliases?: string[];
  pathPrefix: string;
  backendName: string;
  https: boolean;
  updatedAt: Date;
}

/** The cluster page is the way in for all three kinds (routing and the nodes live there, under /routing). */
const clusterUrl = (clusterId: string): string => `/load-balancers/${clusterId}`;
const routingUrl = (clusterId: string): string => `/load-balancers/${clusterId}/routing`;

export function lbClusterDoc(row: LbClusterSearchRow): SearchDoc {
  return {
    id: searchDocId("lb_cluster", row.id),
    kind: "lb_cluster",
    resourceId: row.id,
    ownerUserId: null,
    title: row.name,
    body: [row.virtualIp, row.publicAddress, row.notes].filter(Boolean).join(" · "),
    extra: { virtualIp: row.virtualIp, publicAddress: row.publicAddress },
    url: clusterUrl(row.id),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function lbBackendDoc(row: LbBackendSearchRow): SearchDoc {
  return {
    id: searchDocId("lb_backend", row.id),
    kind: "lb_backend",
    resourceId: row.id,
    ownerUserId: null,
    title: row.name,
    body: [row.clusterName, ...row.servers.map((s) => `${s.name} ${s.address}:${s.port}`)].filter(Boolean).join(" · "),
    extra: { cluster: row.clusterName, servers: row.servers.length },
    url: routingUrl(row.clusterId),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function lbEndpointDoc(row: LbEndpointSearchRow): SearchDoc {
  const scheme = row.https ? "HTTPS" : "HTTP";
  return {
    id: searchDocId("lb_endpoint", row.id),
    kind: "lb_endpoint",
    resourceId: row.id,
    ownerUserId: null,
    title: `${row.domain}${row.pathPrefix}`,
    body: [...(row.aliases ?? []), scheme, `to ${row.backendName}`, row.clusterName].join(" · "),
    extra: { cluster: row.clusterName, backend: row.backendName, https: row.https },
    url: routingUrl(row.clusterId),
    updatedAt: row.updatedAt.toISOString(),
  };
}
