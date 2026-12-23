CREATE TYPE "public"."borrow_request_status" AS ENUM('pending', 'fulfilled', 'withdrawn', 'expired');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'request_fulfilled';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'request_withdrawn';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'request_expired';--> statement-breakpoint
CREATE TABLE "borrow_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"copy_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"requested_days" integer NOT NULL,
	"status" "borrow_request_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_by_id" uuid,
	"closed_at" timestamp with time zone,
	"close_reason" text
);
--> statement-breakpoint
ALTER TABLE "borrow_requests" ADD CONSTRAINT "borrow_requests_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "borrow_requests" ADD CONSTRAINT "borrow_requests_copy_id_copies_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."copies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "borrow_requests" ADD CONSTRAINT "borrow_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "borrow_requests" ADD CONSTRAINT "borrow_requests_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "borrow_requests_book_status_idx" ON "borrow_requests" USING btree ("book_id","status");--> statement-breakpoint
CREATE INDEX "borrow_requests_user_status_idx" ON "borrow_requests" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "borrow_requests_copy_status_idx" ON "borrow_requests" USING btree ("copy_id","status");
