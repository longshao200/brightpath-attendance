ALTER TABLE `teachers` ADD `zoom_scheduling_enabled` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `zoom_booking_requests` (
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
  `provider_status` text DEFAULT 'DISABLED' NOT NULL CHECK (`provider_status` IN ('DISABLED')),
  `approved_lesson_id` text REFERENCES `lesson_instances`(`id`),
  `reviewed_by_account_id` text REFERENCES `accounts`(`id`),
  `reviewed_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_schedule_idx` ON `zoom_booking_requests` (`lesson_date`,`status`);
--> statement-breakpoint
CREATE INDEX `zoom_booking_requests_teacher_idx` ON `zoom_booking_requests` (`teacher_id`);
