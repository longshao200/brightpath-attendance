-- Teaching Team option for one-off Extra / Replacement lessons and their Zoom Slot Requests.
-- team_assignment=1 means the whole saved Teaching Team is responsible, so no single scheduled Teacher is stored.
-- Existing rows keep team_assignment=0 and their Teacher (no rewrite, no backfill).
ALTER TABLE brightpath.lesson_instances ADD COLUMN team_assignment integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances ADD CONSTRAINT lesson_instances_team_assignment_check CHECK (
  team_assignment = 0 OR (team_assignment = 1 AND teacher_id IS NULL AND type IN ('REPLACEMENT','EXTRA'))
) NOT VALID;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances VALIDATE CONSTRAINT lesson_instances_team_assignment_check;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD COLUMN team_assignment integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ALTER COLUMN teacher_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD CONSTRAINT zoom_booking_requests_team_assignment_check CHECK (
  (team_assignment = 0 AND teacher_id IS NOT NULL) OR (team_assignment = 1 AND teacher_id IS NULL)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests VALIDATE CONSTRAINT zoom_booking_requests_team_assignment_check;
