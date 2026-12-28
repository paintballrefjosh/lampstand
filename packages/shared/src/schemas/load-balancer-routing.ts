import { z } from "zod";

/**
 * Load balancers, phases 2-5 (docs/load-balancers.md). All routes are under /api/v1/load-balancers.
 * read = loadbalancers:read:any, operate = loadbalancers:operate, admin = loadbalancers:admin.
 *
 * Phase 2, routing
 *   GET    clusters/:id/backends            LbBackend[]                       read
 *   POST   clusters/:id/backends            LbBackendInput -> LbBackend       admin
 *   PUT    backends/:backendId              LbBackendInput -> LbBackend       admin
 *   DELETE backends/:backendId              { id }   (409 while an endpoint uses it)   admin
 *   GET    clusters/:id/endpoints           LbEndpoint[]                      read
 *   POST   clusters/:id/endpoints           LbEndpointInput -> LbEndpoint     admin
 *   PUT    endpoints/:endpointId            LbEndpointInput -> LbEndpoint     admin
 *   DELETE endpoints/:endpointId            { id }                            admin
 *   GET    clusters/:id/plan                LbPlan   (what an apply would change; also reports drift)  read
 *   POST   clusters/:id/apply               LbApplyInput -> LbApply           admin, operational
 *   GET    clusters/:id/applies             LbApply[]  (newest first, 50)     read
 *   GET    applies/:applyId                 LbApply                           read
 *
 * Phase 3, certificates
 *   GET    clusters/:id/certificates        LbCertificate[]                   read
 *   POST   clusters/:id/certificates        LbCertificateInput -> LbCertificate   admin, operational
 *   POST   certificates/:certId/renew       LbCertificate                     admin, operational
 *   DELETE certificates/:certId             { id }   (409 while an endpoint uses it)   admin, operational
 *   GET    settings                         LbSettings                        admin
 *   PUT    settings                         LbSettingsInput -> LbSettings     admin, session only
 *
 * Phase 4, extras
 *   POST   clusters/:id/servers/state       LbServerStateInput -> LbServerStateResult   operate, operational
 *   GET    endpoints/:endpointId/dns        LbDnsRecord[]                     read
 *   POST   endpoints/:endpointId/dns        LbDnsInput -> LbDnsResult         admin, operational
 *   DELETE dns-records/:recordId            { id }  (only records Lampstand created)   admin, operational
 *
 * Phase 5, adoption
 *   GET    clusters/:id/adoptable           LbAdoptable                       read
 *   POST   clusters/:id/adopt               LbAdoptInput -> LbAdoptResult     admin
 */

/** A name HAProxy accepts for a backend or server. */
export const lbObjectNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.-]+$/, "Letters, numbers, dot, dash and underscore only");

const hostOrIp = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.:_-]+$/, "A host name or IP address");

export const lbServerSchema = z.object({
  name: lbObjectNameSchema,
  address: hostOrIp,
  port: z.number().int().min(1).max(65535),
  weight: z.number().int().min(0).max(256).default(100),
  backup: z.boolean().default(false),
});
export type LbServer = z.infer<typeof lbServerSchema>;

export const LB_BALANCE = ["roundrobin", "leastconn", "source", "first"] as const;

export const lbBackendInputSchema = z.object({
  name: lbObjectNameSchema,
  balance: z.enum(LB_BALANCE).default("roundrobin"),
  healthCheck: z
    .object({
      type: z.enum(["none", "tcp", "http"]).default("tcp"),
      /** For "http": the path requested. No spaces or control characters (it goes into the configuration). */
      path: z.string().max(200).regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$/).default("/"),
      expectStatus: z.number().int().min(100).max(599).nullable().default(null),
      intervalSec: z.number().int().min(1).max(3600).default(5),
    })
    .prefault({}),
  tls: z
    .object({
      enabled: z.boolean().default(false),
      verify: z.boolean().default(true),
    })
    .prefault({}),
  servers: z
    .array(lbServerSchema)
    .min(1)
    .max(64)
    .refine((s) => new Set(s.map((x) => x.name)).size === s.length, "Server names must be different"),
});
export type LbBackendInput = z.infer<typeof lbBackendInputSchema>;
export interface LbBackend extends LbBackendInput {
  id: string;
  clusterId: string;
  createdAt: string;
  updatedAt: string;
}

/** A host name, optionally with a leading "*." wildcard; stored lower-case. */
export const lbDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/, "A domain name such as app.example.org");

export const lbDnsInputSchema = z.object({
  cloudflare: z.boolean().default(false),
  technitium: z.boolean().default(false),
  /** Replace an existing record of that name; without it an existing record is reported and left alone. */
  replaceExisting: z.boolean().default(false),
});
export type LbDnsInput = z.infer<typeof lbDnsInputSchema>;

export const lbEndpointInputSchema = z.object({
  domain: lbDomainSchema,
  /** Further names that go to the same place as `domain`, such as its "www." form. */
  aliases: z.array(lbDomainSchema).max(19).default([]),
  /** "" for the whole host, otherwise a prefix such as "/api". */
  pathPrefix: z.string().trim().max(200).regex(/^(|\/[A-Za-z0-9._~/-]*)$/).default(""),
  backendId: z.string().uuid(),
  /** HTTPS needs a certificate of the same cluster that covers every name. */
  https: z.boolean().default(false),
  redirectHttp: z.boolean().default(false),
  certificateId: z.string().uuid().nullable().default(null),
});
export type LbEndpointInput = z.infer<typeof lbEndpointInputSchema>;
export interface LbEndpoint extends LbEndpointInput {
  id: string;
  clusterId: string;
  backendName: string;
  /** "pending" until an apply has put it on every node, then "live"; "error" with lastError. */
  state: "pending" | "live" | "error";
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LbChange {
  action: "add" | "change" | "remove";
  /** e.g. "backend web", "server web/web1", "route app.example.org", "frontend lampstand_http" */
  object: string;
  before: string | null;
  after: string | null;
}
export interface LbPlan {
  generatedAt: string;
  /** Hash of the desired state and node versions; send it back with the apply so nothing unseen is applied. */
  planId: string;
  nodes: {
    nodeId: string;
    name: string;
    reachable: boolean;
    error: string | null;
    changes: LbChange[];
    /** Managed objects that were edited on the node since the last apply. */
    drift: LbChange[];
  }[];
  /** Reasons an apply is refused (a failing node check, a name already used by an unmanaged object ...). */
  blockers: string[];
}
export const lbApplyInputSchema = z.object({ planId: z.string().min(1).max(128) });
export type LbApplyInput = z.infer<typeof lbApplyInputSchema>;
export interface LbApply {
  id: string;
  clusterId: string;
  status: "running" | "succeeded" | "failed" | "reverted" | "revert_failed";
  startedByName: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  log: { ts: string; nodeId: string | null; message: string }[];
}

export const LB_CERT_METHODS = ["http-01", "dns-01"] as const;
export type LbCertMethod = (typeof LB_CERT_METHODS)[number];
/** Shown whenever HTTP validation is selected. */
export const LB_HTTP01_WARNING =
  "HTTP validation cannot issue wildcard certificates or certificates for internal-only names. It needs public DNS pointing at this cluster and port 80 open from the internet.";

export const lbCertificateInputSchema = z
  .object({
    names: z.array(lbDomainSchema).min(1).max(20),
    method: z.enum(LB_CERT_METHODS),
  })
  .refine((v) => v.method !== "http-01" || v.names.every((n) => !n.startsWith("*.")), {
    message: "A wildcard name needs DNS validation",
    path: ["method"],
  });
export type LbCertificateInput = z.infer<typeof lbCertificateInputSchema>;

export interface LbCertificate {
  id: string;
  clusterId: string;
  names: string[];
  method: LbCertMethod;
  status: "pending" | "issuing" | "issued" | "failed";
  lastError: string | null;
  notBefore: string | null;
  notAfter: string | null;
  nextAttemptAt: string | null;
  /**
   * Whether each node holds and serves the stored certificate. `storageName` is the name the node gave the file (absent
   * until it was stored there), which is what a renewal replaces.
   */
  nodes: { nodeId: string; deployed: boolean; serving: boolean | null; error: string | null; checkedAt: string; storageName?: string | null }[];
  createdAt: string;
  updatedAt: string;
}

export const LB_ACME_DIRECTORIES = ["production", "staging", "custom"] as const;
export const lbSettingsInputSchema = z.object({
  acmeEmail: z.union([z.literal(""), z.string().email().max(254)]),
  acmeDirectory: z.enum(LB_ACME_DIRECTORIES),
  /** Used when acmeDirectory is "custom" (https only). */
  acmeCustomUrl: z.string().trim().max(300).default(""),
  /** Public DNS servers DNS-01 asks for a zone's name servers (addresses; "" = the system resolver only). */
  dnsResolvers: z.string().trim().max(200).default("1.1.1.1, 8.8.8.8, 9.9.9.9"),
  /** "[saved]" keeps the stored token, "" removes it. */
  cloudflareToken: z.string().max(300),
});
export type LbSettingsInput = z.infer<typeof lbSettingsInputSchema>;
export interface LbSettings extends Omit<LbSettingsInput, "cloudflareToken"> {
  cloudflareToken: "" | "[saved]";
}

export const lbServerStateInputSchema = z.object({
  backend: lbObjectNameSchema,
  server: lbObjectNameSchema,
  state: z.enum(["ready", "drain", "maint"]),
});
export type LbServerStateInput = z.infer<typeof lbServerStateInputSchema>;
export interface LbServerStateResult {
  nodes: { nodeId: string; ok: boolean; error: string | null }[];
}

export interface LbDnsRecord {
  id: string;
  endpointId: string;
  provider: "cloudflare" | "technitium";
  zone: string;
  name: string;
  type: string;
  value: string;
  createdAt: string;
}
export interface LbDnsResult {
  results: {
    provider: "cloudflare" | "technitium";
    /** Which of the endpoint's names this is about. */
    name: string;
    status: "created" | "replaced" | "exists" | "error";
    /** What is there now when status is "exists". */
    existing: string | null;
    message: string | null;
  }[];
}

export interface LbAdoptable {
  backends: {
    name: string;
    /** false when it uses settings Lampstand cannot represent; `reason` says which. */
    supported: boolean;
    reason: string | null;
    managed: boolean;
    backend: LbBackendInput | null;
  }[];
  routes: { domain: string; pathPrefix: string; backend: string; supported: boolean; reason: string | null; managed: boolean }[];
}
export const lbAdoptInputSchema = z.object({
  backends: z.array(lbObjectNameSchema).max(500).default([]),
  routes: z.array(z.object({ domain: lbDomainSchema, pathPrefix: z.string().max(200).default("") })).max(500).default([]),
});
export type LbAdoptInput = z.infer<typeof lbAdoptInputSchema>;
export interface LbAdoptResult {
  adoptedBackends: number;
  adoptedRoutes: number;
  skipped: { object: string; reason: string }[];
}
