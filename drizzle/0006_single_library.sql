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
WHERE u."id" = ranked."user_id";