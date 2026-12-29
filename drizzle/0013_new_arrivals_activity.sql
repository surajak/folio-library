ALTER TYPE "public"."notification_kind" ADD VALUE 'new_arrival';--> statement-breakpoint
ALTER TABLE "new_arrival_dispatches" ADD COLUMN "notification_id" uuid;--> statement-breakpoint
ALTER TABLE "new_arrival_dispatches" ADD CONSTRAINT "new_arrival_dispatches_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE set null ON UPDATE no action;
