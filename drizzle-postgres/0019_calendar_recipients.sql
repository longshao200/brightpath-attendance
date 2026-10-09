-- Preserve every existing mapping/event identity; expand uniqueness to each recipient calendar.
CREATE UNIQUE INDEX lesson_calendar_links_recipient_unique ON brightpath.lesson_calendar_links (lesson_instance_id, provider, teacher_id, google_calendar_id);
--> statement-breakpoint
DROP INDEX brightpath.lesson_calendar_links_lesson_provider_unique;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD COLUMN calendar_sync_enabled integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
-- Additive transition receipts prevent already-reconciled legacy rows starving later rows.
CREATE TABLE brightpath.lesson_calendar_policy_transitions (
  lesson_instance_id text PRIMARY KEY REFERENCES brightpath.lesson_instances(id),
  policy_version integer NOT NULL,
  reconciled_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
