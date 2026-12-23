-- Teaching Team option for one-off Extra / Replacement lessons and their Zoom Slot Requests.
-- team_assignment=1 means the whole saved Teaching Team is responsible, so no single scheduled Teacher is stored.
-- SQLite needs a table rebuild to make zoom_booking_requests.teacher_id nullable. Every row, index and trigger is kept;
-- existing rows get team_assignment=0 and keep their Teacher.
ALTER TABLE `lesson_instances` ADD COLUMN `team_assignment` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TRIGGER `lesson_instances_team_assignment_insert_check`
BEFORE INSERT ON `lesson_instances` WHEN NEW.`team_assignment` NOT IN (0,1)
  OR (NEW.`team_assignment` = 1 AND (NEW.`teacher_id` IS NOT NULL OR NEW.`type` NOT IN ('REPLACEMENT','EXTRA')))
BEGIN SELECT RAISE(ABORT, 'invalid lesson team assignment'); END;
--> statement-breakpoint
CREATE TRIGGER `lesson_instances_team_assignment_update_check`
BEFORE UPDATE OF `team_assignment`, `teacher_id`, `type` ON `lesson_instances` WHEN NEW.`team_assignment` NOT IN (0,1)
  OR (NEW.`team_assignment` = 1 AND (NEW.`teacher_id` IS NOT NULL OR NEW.`type` NOT IN ('REPLACEMENT','EXTRA')))
BEGIN SELECT RAISE(ABORT, 'invalid lesson team assignment'); END;
--> statement-breakpoint
CREATE TABLE "zoom_booking_requests_team" (
  `id` text PRIMARY KEY NOT NULL,
  `class_id` text NOT NULL REFERENCES `classes`(`id`),
  `teacher_id` text REFERENCES `teachers`(`id`),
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
  `original_platform_type` text,
  `team_assignment` integer DEFAULT 0 NOT NULL,
  CHECK ((`team_assignment` = 0 AND `teacher_id` IS NOT NULL) OR (`team_assignment` = 1 AND `teacher_id` IS NULL))
);
--> statement-breakpoint
INSERT INTO "zoom_booking_requests_team" ("id", "class_id", "teacher_id", "lesson_type", "lesson_date", "start_time", "end_time", "original_occurrence_date", "notes", "status", "provider_status", "provider_account_key", "provider_meeting_id", "approved_lesson_id", "reviewed_by_account_id", "reviewed_at", "created_at", "updated_at", "calendar_sync_enabled", "provider_meeting_kind", "original_lesson_id", "original_platform_type")
SELECT "id", "class_id", "teacher_id", "lesson_type", "lesson_date", "start_time", "end_time", "original_occurrence_date", "notes", "status", "provider_status", "provider_account_key", "provider_meeting_id", "approved_lesson_id", "reviewed_by_account_id", "reviewed_at", "created_at", "updated_at", "calendar_sync_enabled", "provider_meeting_kind", "original_lesson_id", "original_platform_type" FROM "zoom_booking_requests";
--> statement-breakpoint
DROP TABLE "zoom_booking_requests";
--> statement-breakpoint
ALTER TABLE "zoom_booking_requests_team" RENAME TO "zoom_booking_requests";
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
