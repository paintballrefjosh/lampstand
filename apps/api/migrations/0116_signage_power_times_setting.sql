-- Signage: "Use power times" is a setting now, off for new installs. Where power times already exist it is on, so nothing changes.
INSERT INTO "settings" ("key", "value") SELECT 'signage.power_times', 'true'::jsonb WHERE EXISTS (SELECT 1 FROM "signage_power_schedules") ON CONFLICT ("key") DO NOTHING;
