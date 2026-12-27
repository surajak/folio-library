ALTER TABLE "borrow_requests"
ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;--> statement-breakpoint
UPDATE "borrow_requests"
SET "expires_at" = "created_at" + interval '30 minutes'
WHERE "expires_at" IS NULL;--> statement-breakpoint
ALTER TABLE "borrow_requests"
ALTER COLUMN "expires_at" SET NOT NULL;
