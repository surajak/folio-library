ALTER TABLE "users" ADD COLUMN "role" "role";--> statement-breakpoint
UPDATE "users" AS u
SET "role" = ranked."role"
FROM (
  SELECT
    "user_id",
    CASE
      WHEN bool_or("role" = 'admin') THEN 'admin'::"role"
      WHEN bool_or("role" = 'librarian') THEN 'librarian'::"role"
      ELSE 'member'::"role"
    END AS "role"
  FROM "memberships"
  GROUP BY "user_id"
) AS ranked
WHERE u."id" = ranked."user_id";--> statement-breakpoint

DELETE FROM "activity"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "notifications"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "fines"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "holds"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "loans"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "books"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint
DELETE FROM "invitations"
WHERE "library_id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint

DROP INDEX "memberships_library_user_idx";--> statement-breakpoint
DROP INDEX "memberships_user_idx";--> statement-breakpoint
DROP TABLE "memberships";--> statement-breakpoint

DELETE FROM "libraries"
WHERE "id" NOT IN (
  SELECT "id"
  FROM "libraries"
  ORDER BY "created_at", "id"
  LIMIT 1
);--> statement-breakpoint

DROP INDEX "invitations_active_library_email_idx";--> statement-breakpoint
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "invitations" DROP COLUMN "library_id";--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_active_email_idx" ON "invitations" ("email") WHERE "status" = 'active';--> statement-breakpoint

DROP INDEX "books_library_idx";--> statement-breakpoint
ALTER TABLE "books" DROP CONSTRAINT "books_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "books" DROP COLUMN "library_id";--> statement-breakpoint

DROP INDEX "loans_library_idx";--> statement-breakpoint
ALTER TABLE "loans" DROP CONSTRAINT "loans_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "loans" DROP COLUMN "library_id";--> statement-breakpoint

DROP INDEX "holds_library_idx";--> statement-breakpoint
ALTER TABLE "holds" DROP CONSTRAINT "holds_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "holds" DROP COLUMN "library_id";--> statement-breakpoint

DROP INDEX "fines_library_status_idx";--> statement-breakpoint
ALTER TABLE "fines" DROP CONSTRAINT "fines_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "fines" DROP COLUMN "library_id";--> statement-breakpoint

ALTER TABLE "notifications" DROP CONSTRAINT "notifications_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "library_id";--> statement-breakpoint

DROP INDEX "activity_library_idx";--> statement-breakpoint
ALTER TABLE "activity" DROP CONSTRAINT "activity_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "activity" DROP COLUMN "library_id";--> statement-breakpoint
