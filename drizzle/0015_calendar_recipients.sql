-- Preserve every existing mapping/event identity; expand uniqueness to each recipient calendar.
CREATE UNIQUE INDEX lesson_calendar_links_recipient_unique ON lesson_calendar_links (lesson_instance_id, provider, teacher_id, google_calendar_id);
--> statement-breakpoint
DROP INDEX lesson_calendar_links_lesson_provider_unique;
--> statement-breakpoint
-- Align the missing legacy SQLite Teacher switch with the existing PostgreSQL default.
ALTER TABLE teacher_calendar_connections ADD COLUMN calendar_sync_default_enabled integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE zoom_booking_requests ADD COLUMN calendar_sync_enabled integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
-- Additive transition receipts prevent already-reconciled legacy rows starving later rows.
CREATE TABLE lesson_calendar_policy_transitions (
  lesson_instance_id text PRIMARY KEY REFERENCES lesson_instances(id),
  policy_version integer NOT NULL,
  reconciled_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
