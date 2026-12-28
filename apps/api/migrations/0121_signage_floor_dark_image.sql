ALTER TABLE "signage_floors" ADD COLUMN IF NOT EXISTS "dark_image_attachment_id" uuid;--> statement-breakpoint
ALTER TABLE "signage_floors" ADD COLUMN IF NOT EXISTS "dark_image_width" integer;--> statement-breakpoint
ALTER TABLE "signage_floors" ADD COLUMN IF NOT EXISTS "dark_image_height" integer;