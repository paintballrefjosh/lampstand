-- Upgrades from the web interface on a cluster: the order of the nodes in a rollout.
ALTER TABLE "upgrade_steps" ADD COLUMN IF NOT EXISTS "position" integer DEFAULT 0 NOT NULL;
