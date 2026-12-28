import { z } from "zod";

/**
 * Load balancers (HAProxy), docs/load-balancers.md. Phase 1: clusters, nodes, checks, status, configuration view and
 * the differences between nodes. All routes are under /api/v1/load-balancers.
 *
 *   GET    clusters                          LbCluster[]                    read
 *   GET    clusters/:id                      LbCluster                      read
 *   POST   clusters                          LbClusterInput -> LbCluster    admin
 *   PATCH  clusters/:id                      partial LbClusterInput         admin
 *   DELETE clusters/:id                      { id }  (its nodes go too)     admin
 *   POST   probe-certificate                 LbProbeInput -> LbCertificateInfo   admin
 *   POST   clusters/:id/nodes                LbNodeInput -> LbNode          admin
 *   PATCH  nodes/:nodeId                     LbNodeUpdate -> LbNode         admin
 *   DELETE nodes/:nodeId                     { id }                         admin
 *   POST   nodes/:nodeId/check               LbNode (with the new lastCheck) admin
 *   GET    nodes/:nodeId/status              LbNodeStatus                   read
 *   GET    nodes/:nodeId/config              LbNodeConfig (secrets removed) read
 *   GET    clusters/:id/differences          LbClusterDifferences           read
 *
 * "read" is loadbalancers:read:any, "admin" is loadbalancers:admin.
 */

/** The oldest HAProxy and Data Plane API series a node may run. */
export const LB_MIN_VERSION = "3.2";
/** The newest HAProxy series that has been tested; anything newer is only a warning. */
export const LB_NEWEST_TESTED_VERSION = "3.2";
/** The same for the Data Plane API, which is released on its own (3.2.21 and 3.4.8 are tested against HAProxy 3.2). */
export const LB_NEWEST_TESTED_API_VERSION = "3.4";
export const LB_DEFAULT_API_PORT = 5555;

const shortText = z.string().trim().max(255);

export const lbClusterInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  virtualIp: shortText.default(""),
  publicAddress: shortText.default(""),
  notes: z.string().max(4000).default(""),
});
export type LbClusterInput = z.infer<typeof lbClusterInputSchema>;
export const lbClusterUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  virtualIp: shortText.optional(),
  publicAddress: shortText.optional(),
  notes: z.string().max(4000).optional(),
});
export type LbClusterUpdate = z.infer<typeof lbClusterUpdateSchema>;

/** https only, no credentials, no path, query or fragment: "https://10.0.0.11:5555". */
export const lbApiUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "https:" && !u.username && !u.password && (u.pathname === "/" || u.pathname === "") && !u.search && !u.hash;
    } catch {
      return false;
    }
  }, "Use an https address with no path, such as https://10.0.0.11:5555");

/** SHA-256 of the node's TLS certificate: 32 upper-case hex pairs joined by colons (Node's `fingerprint256`). */
export const lbFingerprintSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/, "Not a SHA-256 certificate fingerprint");

export const lbNodeInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  apiUrl: lbApiUrlSchema,
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(256),
  tlsFingerprint: lbFingerprintSchema,
  /** Apply order, lowest first: the usual standby gets the lowest number. */
  position: z.number().int().min(0).max(100).default(0),
});
export type LbNodeInput = z.infer<typeof lbNodeInputSchema>;
/** `password: "[saved]"` or omitted keeps the stored one. A changed apiUrl, username or fingerprint requires the password again. */
export const lbNodeUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  apiUrl: lbApiUrlSchema.optional(),
  username: z.string().trim().min(1).max(128).optional(),
  password: z.string().min(1).max(256).optional(),
  tlsFingerprint: lbFingerprintSchema.optional(),
  position: z.number().int().min(0).max(100).optional(),
});
export type LbNodeUpdate = z.infer<typeof lbNodeUpdateSchema>;

export const lbProbeSchema = z.object({ apiUrl: lbApiUrlSchema });
export type LbProbeInput = z.infer<typeof lbProbeSchema>;
export interface LbCertificateInfo {
  fingerprint: string;
  subject: string;
  issuer: string;
  validTo: string;
}

export type LbCheckStatus = "ok" | "warn" | "fail";
export interface LbCheckResult {
  /** "connection" | "certificate" | "credentials" | "haproxy_version" | "api_version" | "runtime" | "storage" | "cluster_versions" | "reload" */
  key: string;
  status: LbCheckStatus;
  message: string;
}
export interface LbNodeCheck {
  checkedAt: string;
  /** The worst of the results. */
  status: LbCheckStatus;
  haproxyVersion: string | null;
  apiVersion: string | null;
  results: LbCheckResult[];
}

export interface LbNode {
  id: string;
  clusterId: string;
  name: string;
  apiUrl: string;
  username: string;
  /** Always "[saved]": the password is never returned. */
  password: "[saved]";
  tlsFingerprint: string;
  position: number;
  /** null until the first check. */
  lastCheck: LbNodeCheck | null;
}

export interface LbCluster {
  id: string;
  name: string;
  virtualIp: string;
  publicAddress: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  /** Sorted by position, then name. */
  nodes: LbNode[];
}

export interface LbServerStatus {
  name: string;
  address: string;
  port: number | null;
  /** HAProxy's own word, e.g. "up", "down", "maint", "drain", "no check". */
  status: string;
}
export interface LbNodeStatus {
  fetchedAt: string;
  frontends: { name: string; status: string; sessions: number | null }[];
  backends: { name: string; status: string; servers: LbServerStatus[] }[];
}

export interface LbNodeConfig {
  fetchedAt: string;
  /** The Data Plane API's configuration version. */
  version: number;
  /** haproxy.cfg with passwords and keys replaced by "[hidden]". */
  text: string;
}

export interface LbClusterDifferences {
  fetchedAt: string;
  /** false when fewer than two nodes could be read. */
  comparable: boolean;
  identical: boolean;
  errors: { nodeId: string; message: string }[];
  /** One entry per configuration section ("global", "backend web") that is not the same on every node read. */
  /** `changedLines` are the indexes of the lines of `text` that another node does not have. */
  differences: { section: string; nodes: { nodeId: string; present: boolean; text: string; changedLines: number[] }[] }[];
}
