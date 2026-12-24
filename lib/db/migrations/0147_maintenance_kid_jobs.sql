-- Kids' maintenance jobs (the owner, 2026-12-23: "Could we earmark some house
-- maintenance as things kids could do to receive stars?").
--
-- A parent marks a maintenance task "Kids can do this" in the app: so many
-- stars, for one kid or any kid (maintenance_kid_jobs, one row per task). The
-- job itself is an ordinary chore row (a one-off due on the task's due date),
-- so it shows in Kids → Chores on the wall screen like any chore. Checking it
-- off waits for a parent's approval, like a paid chore; approving pays the
-- stars once through the ledger and marks the maintenance task done, which
-- sets its next due date and makes the next job (api-server
-- lib/maintenanceKidJobs.ts).
--
-- maintenance_kid_job_chores lists every chore that is or was such a job.
-- `open` is true until a parent approves it; at most one open job per task
-- (the partial unique index). `done_on` is the kid's own day when they
-- checked it off, so the task's next due date counts from the day the work
-- was done, not the day a parent approved it.
--
-- New tables, additive only. Safe to run twice. Before this is applied the
-- app and the wall screen work as before, with no kids' jobs.
CREATE TABLE IF NOT EXISTS "maintenance_kid_jobs" (
  "task_id" integer PRIMARY KEY REFERENCES "maintenance_tasks"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "points" integer NOT NULL,
  -- Null: any kid (a kid deleted later leaves the job for any kid).
  "member_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "updated_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "maintenance_kid_jobs_points_check" CHECK ("points" BETWEEN 0 AND 1000)
);
CREATE INDEX IF NOT EXISTS "maintenance_kid_jobs_household_idx" ON "maintenance_kid_jobs" ("household_id");
CREATE INDEX IF NOT EXISTS "maintenance_kid_jobs_member_idx" ON "maintenance_kid_jobs" ("member_id");

CREATE TABLE IF NOT EXISTS "maintenance_kid_job_chores" (
  "chore_id" integer PRIMARY KEY REFERENCES "chores"("id") ON DELETE CASCADE,
  -- Null once the task is deleted: a job waiting for a parent can still be approved (stars only).
  "task_id" integer REFERENCES "maintenance_tasks"("id") ON DELETE SET NULL,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "open" boolean NOT NULL DEFAULT true,
  "done_on" date,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "maintenance_kid_job_chores_one_open"
  ON "maintenance_kid_job_chores" ("task_id") WHERE "open" AND "task_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "maintenance_kid_job_chores_household_idx" ON "maintenance_kid_job_chores" ("household_id");
