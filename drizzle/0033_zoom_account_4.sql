-- Add ZOOM_ACCOUNT_4 (the new Zoom Account 2) as a separate provider identity. ZOOM_ACCOUNT_2 stays valid.
-- SQLite requires a table rebuild to widen a CHECK constraint. Copy every row and preserve the existing keys, indexes, foreign keys
-- and the 0032 original_platform_type column and triggers. No row is rewritten: provider_account_key values are copied as they are.
CREATE TABLE "zoom_class_mappings_account_4" (
  `provider_account_key` text NOT NULL CHECK (`provider_account_key` IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')),
  `zoom_meeting_id` text NOT NULL,
  `class_id` text REFERENCES `classes`(`id`),
  `zoom_host_id` text,
  `zoom_topic_snapshot` text,
  `disposition` text NOT NULL CHECK (`disposition` IN ('LINKED','IGNORED')),
  `reconciliation_state` text DEFAULT 'MATCHED' NOT NULL CHECK (`reconciliation_state` IN ('MATCHED','SCHEDULE_MISMATCH','UNSUPPORTED_RECURRENCE','PROVIDER_MISSING')),
  `acted_by_account_id` text REFERENCES `accounts`(`id`),
  `last_seen_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `class_slot_id` text REFERENCES `class_weekly_slots`(`id`) ON DELETE SET NULL,
  PRIMARY KEY (`provider_account_key`,`zoom_meeting_id`),
  CHECK ((`disposition`='LINKED' AND `class_id` IS NOT NULL) OR (`disposition`='IGNORED' AND `class_id` IS NULL))
);
--> statement-breakpoint
INSERT INTO "zoom_class_mappings_account_4" ("provider_account_key", "zoom_meeting_id", "class_id", "zoom_host_id", "zoom_topic_snapshot", "disposition", "reconciliation_state", "acted_by_account_id", "last_seen_at", "created_at", "updated_at", "class_slot_id")
SELECT "provider_account_key", "zoom_meeting_id", "class_id", "zoom_host_id", "zoom_topic_snapshot", "disposition", "reconciliation_state", "acted_by_account_id", "last_seen_at", "created_at", "updated_at", "class_slot_id" FROM "zoom_class_mappings";
--> statement-breakpoint
DROP TABLE "zoom_class_mappings";
--> statement-breakpoint
ALTER TABLE "zoom_class_mappings_account_4" RENAME TO "zoom_class_mappings";
--> statement-breakpoint
CREATE INDEX `zoom_class_mappings_class_idx` ON `zoom_class_mappings` (`class_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_class_mappings_linked_legacy_class_unique` ON `zoom_class_mappings` (`class_id`) WHERE `disposition`='LINKED' AND `class_slot_id` IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_class_mappings_linked_slot_unique` ON `zoom_class_mappings` (`class_slot_id`) WHERE `disposition`='LINKED' AND `class_slot_id` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_class_mappings_provider_identity_unique` ON `zoom_class_mappings` (`provider_account_key`,`zoom_meeting_id`);
--> statement-breakpoint
CREATE INDEX `zoom_class_mappings_slot_idx` ON `zoom_class_mappings` (`class_slot_id`);
--> statement-breakpoint
CREATE TABLE "zoom_booking_requests_account_4" (
  `id` text PRIMARY KEY NOT NULL,
  `class_id` text NOT NULL REFERENCES `classes`(`id`),
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`),
  `lesson_type` text NOT NULL CHECK (`lesson_type` IN ('REPLACEMENT','EXTRA')),
  `lesson_date` text NOT NULL,
  `start_time` text NOT NULL,
  `end_time` text NOT NULL,
  `original_occurrence_date` text,
  `notes` text,
  `status` text DEFAULT 'PENDING' NOT NULL CHECK (`status` IN ('PENDING','BOOKED','REJECTED','CANCELLED')),
  `provider_status` text DEFAULT 'DISABLED' NOT NULL CHECK (`provider_status` IN ('DISABLED','CREATING','BOOKED','PROVIDER_MISSING','FAILED','CANCELLED')),
  `provider_account_key` text CHECK (`provider_account_key` IS NULL OR `provider_account_key` IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')),
  `provider_meeting_id` text,
  `approved_lesson_id` text REFERENCES `lesson_instances`(`id`),
  `reviewed_by_account_id` text REFERENCES `accounts`(`id`),
  `reviewed_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `calendar_sync_enabled` integer DEFAULT 0 NOT NULL,
  `provider_meeting_kind` text DEFAULT 'ONE_OFF' NOT NULL CHECK (`provider_meeting_kind` IN ('ONE_OFF', 'RECURRING')),
  `original_lesson_id` text,
  `original_platform_type` text
);
--> statement-breakpoint
INSERT INTO "zoom_booking_requests_account_4" ("id", "class_id", "teacher_id", "lesson_type", "lesson_date", "start_time", "end_time", "original_occurrence_date", "notes", "status", "provider_status", "provider_account_key", "provider_meeting_id", "approved_lesson_id", "reviewed_by_account_id", "reviewed_at", "created_at", "updated_at", "calendar_sync_enabled", "provider_meeting_kind", "original_lesson_id", "original_platform_type")
SELECT "id", "class_id", "teacher_id", "lesson_type", "lesson_date", "start_time", "end_time", "original_occurrence_date", "notes", "status", "provider_status", "provider_account_key", "provider_meeting_id", "approved_lesson_id", "reviewed_by_account_id", "reviewed_at", "created_at", "updated_at", "calendar_sync_enabled", "provider_meeting_kind", "original_lesson_id", "original_platform_type" FROM "zoom_booking_requests";
--> statement-breakpoint
DROP TABLE "zoom_booking_requests";
--> statement-breakpoint
ALTER TABLE "zoom_booking_requests_account_4" RENAME TO "zoom_booking_requests";
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_booking_requests_live_replacement_source_unique` ON `zoom_booking_requests` (`class_id`,`original_lesson_id`) WHERE `lesson_type` = 'REPLACEMENT' AND `status` IN ('PENDING', 'BOOKED') AND `original_lesson_id` IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_booking_requests_provider_identity_unique` ON `zoom_booking_requests` (`provider_account_key`,`provider_meeting_id`) WHERE `provider_meeting_id` IS NOT NULL AND `provider_meeting_kind` = 'ONE_OFF';
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_schedule_idx` ON `zoom_booking_requests` (`lesson_date`,`status`);
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_teacher_idx` ON `zoom_booking_requests` (`teacher_id`);
--> statement-breakpoint
CREATE TRIGGER `zoom_booking_requests_original_platform_insert_check`
BEFORE INSERT ON `zoom_booking_requests` WHEN NEW.`original_platform_type` IS NOT NULL AND NEW.`original_platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')
BEGIN SELECT RAISE(ABORT, 'invalid original platform'); END;
--> statement-breakpoint
CREATE TRIGGER `zoom_booking_requests_original_platform_update_check`
BEFORE UPDATE OF `original_platform_type` ON `zoom_booking_requests` WHEN NEW.`original_platform_type` IS NOT NULL AND NEW.`original_platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')
BEGIN SELECT RAISE(ABORT, 'invalid original platform'); END;
