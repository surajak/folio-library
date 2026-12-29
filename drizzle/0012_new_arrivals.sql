ALTER TABLE "notification_preferences" ALTER COLUMN "categories" SET DEFAULT '{"due_reminders": true, "waitlist_available": true, "new_arrivals": true}'::jsonb;--> statement-breakpoint
CREATE TABLE "new_arrivals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "new_arrivals" ADD CONSTRAINT "new_arrivals_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "new_arrivals_book_idx" ON "new_arrivals" USING btree ("book_id");--> statement-breakpoint
CREATE TABLE "new_arrival_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"href" text NOT NULL,
	"book_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "new_arrival_dispatches" ADD CONSTRAINT "new_arrival_dispatches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "new_arrival_dispatches_user_created_idx" ON "new_arrival_dispatches" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "new_arrival_dispatches_user_sent_idx" ON "new_arrival_dispatches" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "new_arrival_dispatches_one_open_per_user_idx" ON "new_arrival_dispatches" USING btree ("user_id") WHERE "new_arrival_dispatches"."sent_at" is null;--> statement-breakpoint
CREATE TABLE "new_arrival_dispatch_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"arrival_id" uuid NOT NULL,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "new_arrival_dispatch_books" ADD CONSTRAINT "new_arrival_dispatch_books_dispatch_id_new_arrival_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."new_arrival_dispatches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "new_arrival_dispatch_books" ADD CONSTRAINT "new_arrival_dispatch_books_arrival_id_new_arrivals_id_fk" FOREIGN KEY ("arrival_id") REFERENCES "public"."new_arrivals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "new_arrival_dispatch_books" ADD CONSTRAINT "new_arrival_dispatch_books_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "new_arrival_dispatch_books_dispatch_arrival_idx" ON "new_arrival_dispatch_books" USING btree ("dispatch_id","arrival_id");--> statement-breakpoint
CREATE UNIQUE INDEX "new_arrival_dispatch_books_user_arrival_idx" ON "new_arrival_dispatch_books" USING btree ("user_id","arrival_id");--> statement-breakpoint
CREATE INDEX "new_arrival_dispatch_books_arrival_idx" ON "new_arrival_dispatch_books" USING btree ("arrival_id");--> statement-breakpoint
CREATE TABLE "new_arrival_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "new_arrival_deliveries" ADD CONSTRAINT "new_arrival_deliveries_dispatch_id_new_arrival_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."new_arrival_dispatches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "new_arrival_deliveries" ADD CONSTRAINT "new_arrival_deliveries_subscription_id_push_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "new_arrival_deliveries_dispatch_subscription_idx" ON "new_arrival_deliveries" USING btree ("dispatch_id","subscription_id");
