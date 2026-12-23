CREATE TYPE "public"."return_request_status" AS ENUM('pending', 'confirmed', 'withdrawn', 'expired');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_confirmed';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_withdrawn';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_expired';--> statement-breakpoint
CREATE TABLE "return_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"copy_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "return_request_status" DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by_id" uuid,
	"close_reason" text
);
--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_copy_id_copies_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."copies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "return_requests_loan_status_idx" ON "return_requests" USING btree ("loan_id","status");--> statement-breakpoint
CREATE INDEX "return_requests_user_requested_idx" ON "return_requests" USING btree ("user_id","requested_at" DESC);--> statement-breakpoint
CREATE INDEX "return_requests_status_expires_idx" ON "return_requests" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "return_requests_one_pending_per_loan_idx" ON "return_requests" USING btree ("loan_id") WHERE "status" = 'pending';
