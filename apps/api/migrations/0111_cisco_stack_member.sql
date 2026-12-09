-- Which stack member of a Catalyst stack (or a former member, ports named Gi2/0/x) the switch picture shows.
-- null = the lowest member the switch reports. Additive: older code ignores the column.
ALTER TABLE "cisco_switches" ADD COLUMN IF NOT EXISTS "stack_member" integer;
