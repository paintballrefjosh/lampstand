import { pgTable, text, boolean, timestamp, uuid, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import type { LbNodeCheck, LbServer, LbCertificate, LbApply, LbCertMethod } from "@lampstand/shared";
import { users } from "./users";

/**
 * Load balancers (docs/load-balancers.md). The rows are the desired state: a backend or endpoint that has a row here is
 * managed by Lampstand; everything else on a node is never changed.
 */
export const lbClusters = pgTable("lb_clusters", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  virtualIp: text("virtual_ip").notNull().default(""),
  publicAddress: text("public_address").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  // The apply lease (one apply or certificate deployment at a time) and what the last successful apply put on the nodes.
  claimedBy: text("claimed_by"),
  claimedUntil: timestamp("claimed_until"),
  appliedAt: timestamp("applied_at"),
  appliedState: jsonb("applied_state").$type<unknown>(),
  driftSummary: text("drift_summary").notNull().default(""),
});

export const lbNodes = pgTable(
  "lb_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clusterId: uuid("cluster_id").notNull().references(() => lbClusters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    apiUrl: text("api_url").notNull(),
    username: text("username").notNull(),
    passwordEnc: text("password_enc").notNull(),
    tlsFingerprint: text("tls_fingerprint").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    lastCheck: jsonb("last_check").$type<LbNodeCheck>(),
    // Why the node must be resynced before the next change ("" = healthy): set after a failed reload, which leaves the
    // Data Plane API's model different from the file HAProxy runs (docs/load-balancers-trial.md, b).
    degraded: text("degraded").notNull().default(""),
  },
  (t) => ({ clusterIdx: index("lb_nodes_cluster_idx").on(t.clusterId) }),
);

export const lbBackends = pgTable(
  "lb_backends",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clusterId: uuid("cluster_id").notNull().references(() => lbClusters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    balance: text("balance").notNull().default("roundrobin"),
    healthCheck: jsonb("health_check").$type<{ type: "none" | "tcp" | "http"; path: string; expectStatus: number | null; intervalSec: number }>().notNull(),
    tls: jsonb("tls").$type<{ enabled: boolean; verify: boolean }>().notNull(),
    servers: jsonb("servers").$type<LbServer[]>().notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({ nameIdx: uniqueIndex("lb_backends_cluster_name_idx").on(t.clusterId, t.name) }),
);

export const lbCertificates = pgTable(
  "lb_certificates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clusterId: uuid("cluster_id").notNull().references(() => lbClusters.id, { onDelete: "cascade" }),
    names: jsonb("names").$type<string[]>().notNull(),
    method: text("method").$type<LbCertMethod>().notNull(),
    certPem: text("cert_pem"),
    keyEnc: text("key_enc"),
    notBefore: timestamp("not_before"),
    notAfter: timestamp("not_after"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    // Written by the issuing and renewal jobs.
    status: text("status").$type<LbCertificate["status"]>().notNull().default("pending"),
    lastError: text("last_error"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at"),
    claimedUntil: timestamp("claimed_until"),
    nodeState: jsonb("node_state").$type<LbCertificate["nodes"]>(),
    alertedProblem: text("alerted_problem").notNull().default(""),
  },
  (t) => ({ clusterIdx: index("lb_certificates_cluster_idx").on(t.clusterId) }),
);

export const lbEndpoints = pgTable(
  "lb_endpoints",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clusterId: uuid("cluster_id").notNull().references(() => lbClusters.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    pathPrefix: text("path_prefix").notNull().default(""),
    backendId: uuid("backend_id").notNull().references(() => lbBackends.id, { onDelete: "cascade" }),
    https: boolean("https").notNull().default(false),
    redirectHttp: boolean("redirect_http").notNull().default(false),
    certificateId: uuid("certificate_id").references(() => lbCertificates.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    state: text("state").$type<"pending" | "live" | "error">().notNull().default("pending"),
    lastError: text("last_error"),
  },
  (t) => ({ routeIdx: uniqueIndex("lb_endpoints_route_idx").on(t.clusterId, t.domain, t.pathPrefix) }),
);

/** DNS records Lampstand created for an endpoint: the only ones it may remove. */
export const lbDnsRecords = pgTable(
  "lb_dns_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    endpointId: uuid("endpoint_id").notNull().references(() => lbEndpoints.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"cloudflare" | "technitium">().notNull(),
    zone: text("zone").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    value: text("value").notNull(),
    providerRecordId: text("provider_record_id").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({ endpointIdx: index("lb_dns_records_endpoint_idx").on(t.endpointId) }),
);

/** One run of "apply". `revert_enc` holds each node's configuration from before, encrypted (it can contain passwords). */
export const lbApplies = pgTable(
  "lb_applies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clusterId: uuid("cluster_id").notNull().references(() => lbClusters.id, { onDelete: "cascade" }),
    status: text("status").$type<LbApply["status"]>().notNull().default("running"),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
    error: text("error"),
    log: jsonb("log").$type<LbApply["log"]>().notNull(),
    revertEnc: text("revert_enc"),
  },
  (t) => ({ clusterIdx: index("lb_applies_cluster_idx").on(t.clusterId, t.startedAt), startedIdx: index("lb_applies_started_idx").on(t.startedAt) }),
);
