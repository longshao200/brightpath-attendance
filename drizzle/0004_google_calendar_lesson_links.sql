CREATE TABLE `lesson_calendar_links` (
  `id` text PRIMARY KEY NOT NULL,
  `lesson_instance_id` text NOT NULL REFERENCES `lesson_instances`(`id`),
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`),
  `provider` text DEFAULT 'GOOGLE' NOT NULL CHECK (`provider` IN ('GOOGLE')),
  `google_calendar_id` text NOT NULL,
  `google_event_id` text,
  `sync_status` text DEFAULT 'PENDING' NOT NULL CHECK (`sync_status` IN ('PENDING', 'SYNCED', 'FAILED')),
  `last_synced_at` text,
  `last_error_code` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `lesson_calendar_links_lesson_provider_unique`
  ON `lesson_calendar_links` (`lesson_instance_id`, `provider`);
CREATE INDEX `lesson_calendar_links_teacher_idx`
  ON `lesson_calendar_links` (`teacher_id`);
