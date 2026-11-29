-- Extend the existing reminder ledger with the weekly Lesson Note digest.
-- No new table, no data rewrite; existing rows remain valid.
ALTER TABLE brightpath.email_deliveries DROP CONSTRAINT email_deliveries_reminder_type_check;
--> statement-breakpoint
ALTER TABLE brightpath.email_deliveries ADD CONSTRAINT email_deliveries_reminder_type_check
 CHECK (reminder_type IN ('CLASS_30_MIN','CLASS_5_MIN','CLASS_END_5_MIN','MISSING_LESSON_NOTES_MONTHLY','MISSING_LESSON_NOTES_WEEKLY'));
