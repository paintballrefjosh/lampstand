-- New accounts start on the wide page width. Existing accounts keep what they have (a stored "standard" cannot be told from a choice).
ALTER TABLE "users" ALTER COLUMN "page_width" SET DEFAULT 'wide';
