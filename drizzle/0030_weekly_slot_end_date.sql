-- Optional inclusive End Date per Weekly Slot. NULL keeps the slot open-ended; no backfill.
ALTER TABLE `class_weekly_slots` ADD COLUMN `end_date` text;
