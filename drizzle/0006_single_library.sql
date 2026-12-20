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
