-- Load balancers (docs/load-balancers.md): clusters, nodes, managed backends and endpoints, certificates, DNS records
-- Lampstand created, and apply history. Additive: older code ignores the tables.
CREATE TABLE IF NOT EXISTS "lb_clusters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "virtual_ip" text DEFAULT '' NOT NULL,
  "public_address" text DEFAULT '' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "claimed_by" text,
  "claimed_until" timestamp,
  "applied_at" timestamp,
  "applied_state" jsonb,
  "drift_summary" text DEFAULT '' NOT NULL,
  CONSTRAINT "lb_clusters_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_nodes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cluster_id" uuid NOT NULL REFERENCES "lb_clusters"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "api_url" text NOT NULL,
  "username" text NOT NULL,
  "password_enc" text NOT NULL,
  "tls_fingerprint" text NOT NULL,
  "position" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "last_check" jsonb,
  "degraded" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lb_nodes_cluster_idx" ON "lb_nodes" ("cluster_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_backends" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cluster_id" uuid NOT NULL REFERENCES "lb_clusters"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "balance" text DEFAULT 'roundrobin' NOT NULL,
  "health_check" jsonb NOT NULL,
  "tls" jsonb NOT NULL,
  "servers" jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lb_backends_cluster_name_idx" ON "lb_backends" ("cluster_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_certificates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cluster_id" uuid NOT NULL REFERENCES "lb_clusters"("id") ON DELETE cascade,
  "names" jsonb NOT NULL,
  "method" text NOT NULL,
  "cert_pem" text,
  "key_enc" text,
  "not_before" timestamp,
  "not_after" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "last_error" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp,
  "claimed_until" timestamp,
  "node_state" jsonb,
  "alerted_problem" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lb_certificates_cluster_idx" ON "lb_certificates" ("cluster_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_endpoints" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cluster_id" uuid NOT NULL REFERENCES "lb_clusters"("id") ON DELETE cascade,
  "domain" text NOT NULL,
  "path_prefix" text DEFAULT '' NOT NULL,
  "backend_id" uuid NOT NULL REFERENCES "lb_backends"("id") ON DELETE cascade,
  "https" boolean DEFAULT false NOT NULL,
  "redirect_http" boolean DEFAULT false NOT NULL,
  "certificate_id" uuid REFERENCES "lb_certificates"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "state" text DEFAULT 'pending' NOT NULL,
  "last_error" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lb_endpoints_route_idx" ON "lb_endpoints" ("cluster_id","domain","path_prefix");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_dns_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "endpoint_id" uuid NOT NULL REFERENCES "lb_endpoints"("id") ON DELETE cascade,
  "provider" text NOT NULL,
  "zone" text NOT NULL,
  "name" text NOT NULL,
  "type" text NOT NULL,
  "value" text NOT NULL,
  "provider_record_id" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lb_dns_records_endpoint_idx" ON "lb_dns_records" ("endpoint_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lb_applies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cluster_id" uuid NOT NULL REFERENCES "lb_clusters"("id") ON DELETE cascade,
  "status" text DEFAULT 'running' NOT NULL,
  "started_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "started_at" timestamp DEFAULT now() NOT NULL,
  "finished_at" timestamp,
  "error" text,
  "log" jsonb NOT NULL,
  "revert_enc" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lb_applies_cluster_idx" ON "lb_applies" ("cluster_id","started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lb_applies_started_idx" ON "lb_applies" ("started_at");
--> statement-breakpoint
-- The admin group holds the new module on existing installs (the seed covers fresh ones).
INSERT INTO "group_module_access" ("group_id", "module_key", "tier")
SELECT "id", 'loadbalancers', 'admin' FROM "groups" WHERE "name" = 'admin'
ON CONFLICT DO NOTHING;
