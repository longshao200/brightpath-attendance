-- Google Meet code for a Weekly Slot whose Platform is Google Meet.
-- Nullable: existing slots keep no code (no rewrite, no backfill).
ALTER TABLE brightpath.class_weekly_slots ADD COLUMN IF NOT EXISTS meet_code text;
--> statement-breakpoint
ALTER TABLE brightpath.class_weekly_slots ADD CONSTRAINT class_weekly_slots_meet_code_check CHECK (
  meet_code IS NULL OR meet_code ~ '^[a-z]{3}-[a-z]{4}-[a-z]{3}$'
);
