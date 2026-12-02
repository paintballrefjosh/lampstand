CREATE TABLE IF NOT EXISTS "nav_alert_dismissals" (
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"alert_id" text NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nav_alert_dismissals_user_id_alert_id_pk" PRIMARY KEY("user_id","alert_id")
);
