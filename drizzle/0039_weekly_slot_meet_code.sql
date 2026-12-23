-- Google Meet code for a Weekly Slot whose Platform is Google Meet.
-- Nullable: existing slots keep no code (no rewrite, no backfill).
ALTER TABLE `class_weekly_slots` ADD COLUMN `meet_code` text CHECK (`meet_code` IS NULL OR (length(`meet_code`) = 12 AND `meet_code` GLOB '[a-z][a-z][a-z]-[a-z][a-z][a-z][a-z]-[a-z][a-z][a-z]'));
