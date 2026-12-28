import { z } from "zod";
import { PERMISSIONS } from "@lampstand/shared";
import { defineTool } from "../bridge.types";

const id = z.string().uuid();
const READ = PERMISSIONS.LOADBALANCERS_READ_ANY;

/**
 * Load balancers (HAProxy, docs/load-balancers.md): reads only. The reads that contact a node (its status, its configuration,
 * the differences between nodes, what adoption could take over) are operational: they reach live equipment, so only a token
 * with the operational level sees them. Every change is a person's job in the web app (see route-rules.ts).
 */
export const LOADBALANCER_TOOLS = [
  // ---- Clusters and what they hold (from the database) ----
  defineTool({
    name: "loadbalancers_list_clusters",
    title: "Load balancer clusters",
    description: "Every HAProxy cluster Lampstand manages: its name, virtual IP, public address and nodes in apply order (their addresses, never their passwords).",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters",
    permissions: [READ],
    input: z.object({}),
  }),
  defineTool({
    name: "loadbalancers_get_cluster",
    title: "One load balancer cluster",
    description: "One cluster with its nodes, their last check result (versions, reachability, storage) and when it was checked.",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters/:id",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_list_backends",
    title: "Managed backends of a cluster",
    description: "The backends Lampstand manages in one cluster: their servers, balancing, health check and TLS. Objects on the nodes that Lampstand does not manage are not listed (loadbalancers_node_status shows what runs).",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters/:id/backends",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_list_endpoints",
    title: "Managed endpoints of a cluster",
    description: "The domains (with their further names) and path prefixes a cluster routes, each with its backend, whether it is HTTPS, its certificate and its state (pending, live or error with the last error).",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters/:id/endpoints",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_get_plan",
    title: "What the next apply would change",
    description: "The changes a cluster's next apply would make on each node, the drift (managed objects edited by hand on a node since the last apply) and the reasons an apply would be refused. Read it before any change. Reads the nodes live, so it is operational.",
    cls: "operational",
    method: "GET",
    path: "/load-balancers/clusters/:id/plan",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_list_applies",
    title: "Applies of a cluster",
    description: "The last 50 applies of a cluster, newest first: status (running, succeeded, failed, reverted), who started it, and the log.",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters/:id/applies",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_get_apply",
    title: "One apply",
    description: "One apply with its full log: what was done on each node and why it failed or was reverted, if it did.",
    cls: "read",
    method: "GET",
    path: "/load-balancers/applies/:applyId",
    permissions: [READ],
    input: z.object({ applyId: id }),
  }),
  defineTool({
    name: "loadbalancers_list_certificates",
    title: "Certificates of a cluster",
    description: "The certificates of a cluster: their names, validation method, expiry, renewal state and whether each node holds and serves them. Private keys are never returned.",
    cls: "read",
    method: "GET",
    path: "/load-balancers/clusters/:id/certificates",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_list_endpoint_dns",
    title: "DNS records of an endpoint",
    description: "The DNS records Lampstand created for one endpoint (Cloudflare or Technitium). Only those; other records of the same names are not listed here.",
    cls: "read",
    method: "GET",
    path: "/load-balancers/endpoints/:endpointId/dns",
    permissions: [READ],
    input: z.object({ endpointId: id }),
  }),

  // ---- Operational: these contact the nodes on each call ----
  defineTool({
    name: "loadbalancers_node_status",
    title: "Load balancer node: status",
    description: "What one node is doing right now, read from it: each frontend's status and sessions, and each backend's servers with their state (ready, drain, maint or the health check result). Contacts the node.",
    cls: "operational",
    method: "GET",
    path: "/load-balancers/nodes/:nodeId/status",
    permissions: [READ],
    input: z.object({ nodeId: id }),
  }),
  defineTool({
    name: "loadbalancers_node_config",
    title: "Load balancer node: configuration",
    description: "One node's haproxy.cfg as it is on the node, with secrets removed, and the Data Plane API's configuration version. Contacts the node.",
    cls: "operational",
    method: "GET",
    path: "/load-balancers/nodes/:nodeId/config",
    permissions: [READ],
    input: z.object({ nodeId: id }),
  }),
  defineTool({
    name: "loadbalancers_differences",
    title: "Differences between the nodes of a cluster",
    description: "Where the nodes of a cluster are configured differently, section by section (redacted). Contacts every node; a node that cannot be read is listed in errors.",
    cls: "operational",
    method: "GET",
    path: "/load-balancers/clusters/:id/differences",
    permissions: [READ],
    input: z.object({ id }),
  }),
  defineTool({
    name: "loadbalancers_adoptable",
    title: "What can be taken over from the nodes",
    description: "What a cluster's nodes run that Lampstand could manage (adoption): each backend and route, whether it is supported and, when not, why. Reads the nodes live; changes nothing.",
    cls: "operational",
    method: "GET",
    path: "/load-balancers/clusters/:id/adoptable",
    permissions: [READ],
    input: z.object({ id }),
  }),
];
