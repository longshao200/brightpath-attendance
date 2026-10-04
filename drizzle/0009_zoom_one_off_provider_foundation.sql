CREATE TABLE `zoom_booking_requests_provider_foundation` (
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
  `provider_account_key` text CHECK (`provider_account_key` IS NULL OR `provider_account_key` IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2')),
  `provider_meeting_id` text,
  `approved_lesson_id` text REFERENCES `lesson_instances`(`id`),
  `reviewed_by_account_id` text REFERENCES `accounts`(`id`),
  `reviewed_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
INSERT INTO `zoom_booking_requests_provider_foundation` (`id`,`class_id`,`teacher_id`,`lesson_type`,`lesson_date`,`start_time`,`end_time`,`original_occurrence_date`,`notes`,`status`,`provider_status`,`provider_account_key`,`approved_lesson_id`,`reviewed_by_account_id`,`reviewed_at`,`created_at`,`updated_at`)
SELECT `id`,`class_id`,`teacher_id`,`lesson_type`,`lesson_date`,`start_time`,`end_time`,`original_occurrence_date`,`notes`,`status`,`provider_status`,`provider_account_key`,`approved_lesson_id`,`reviewed_by_account_id`,`reviewed_at`,`created_at`,`updated_at` FROM `zoom_booking_requests`;
--> statement-breakpoint
DROP TABLE `zoom_booking_requests`;
--> statement-breakpoint
ALTER TABLE `zoom_booking_requests_provider_foundation` RENAME TO `zoom_booking_requests`;
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_schedule_idx` ON `zoom_booking_requests` (`lesson_date`,`status`);
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_teacher_idx` ON `zoom_booking_requests` (`teacher_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `zoom_booking_requests_provider_identity_unique` ON `zoom_booking_requests` (`provider_account_key`,`provider_meeting_id`) WHERE `provider_meeting_id` IS NOT NULL;
