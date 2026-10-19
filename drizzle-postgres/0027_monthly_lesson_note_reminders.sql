-- Extend the existing reminder ledger; no new mail pipeline or delivery table.
ALTER TABLE brightpath.email_deliveries DROP CONSTRAINT email_deliveries_reminder_type_check;
--> statement-breakpoint
ALTER TABLE brightpath.email_deliveries ADD CONSTRAINT email_deliveries_reminder_type_check
 CHECK (reminder_type IN ('CLASS_30_MIN','CLASS_5_MIN','CLASS_END_5_MIN','MISSING_LESSON_NOTES_MONTHLY'));
--> statement-breakpoint
-- Preserve the exact message for safe retries using the same provider key.
ALTER TABLE brightpath.email_deliveries ADD COLUMN message_payload jsonb;
