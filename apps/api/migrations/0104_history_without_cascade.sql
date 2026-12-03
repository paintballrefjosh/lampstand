-- Deleting a host or service cascaded through its whole history inside one request (seconds, or past the query timeout).
-- The history tables no longer reference their parent; the infra-orphan-purge job removes what is left behind.
ALTER TABLE "infra_metric_samples" DROP CONSTRAINT IF EXISTS "infra_metric_samples_target_id_fkey";
--> statement-breakpoint
ALTER TABLE "infra_metric_rollups" DROP CONSTRAINT IF EXISTS "infra_metric_rollups_target_id_fkey";
--> statement-breakpoint
ALTER TABLE "service_metric_samples" DROP CONSTRAINT IF EXISTS "service_metric_samples_instance_id_fkey";
--> statement-breakpoint
ALTER TABLE "service_metric_rollups" DROP CONSTRAINT IF EXISTS "service_metric_rollups_instance_id_fkey";
