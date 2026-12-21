-- Folio serves one library in India: Indian Rupees only, stored as paise (integer minor units).
-- Schema defaults move to the approved policy values; existing rows are updated to match.
-- Historical fines.amount_cents are deliberately untouched: no conversion, rescaling or
-- recalculation of recorded fines.

ALTER TABLE "libraries" ALTER COLUMN "fine_per_day_cents" SET DEFAULT 2500;--> statement-breakpoint
ALTER TABLE "libraries" ALTER COLUMN "max_fine_cents" SET DEFAULT 100000;--> statement-breakpoint
ALTER TABLE "libraries" ALTER COLUMN "lost_item_fee_cents" SET DEFAULT 200000;--> statement-breakpoint
ALTER TABLE "libraries" ALTER COLUMN "block_at_cents" SET DEFAULT 50000;--> statement-breakpoint
ALTER TABLE "libraries" ALTER COLUMN "currency" SET DEFAULT 'INR';--> statement-breakpoint

UPDATE "libraries" SET
  "currency" = 'INR',
  "fine_per_day_cents" = 2500,
  "max_fine_cents" = 100000,
  "lost_item_fee_cents" = 200000,
  "block_at_cents" = 50000;
