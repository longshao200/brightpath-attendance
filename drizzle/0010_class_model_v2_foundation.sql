PRAGMA foreign_keys=ON;

CREATE TABLE `class_teachers` (
  `class_id` text NOT NULL REFERENCES `classes`(`id`) ON DELETE CASCADE,
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `class_teachers_class_teacher_unique` ON `class_teachers` (`class_id`,`teacher_id`);
CREATE INDEX `class_teachers_teacher_idx` ON `class_teachers` (`teacher_id`);

CREATE TABLE `class_weekly_slots` (
  `id` text PRIMARY KEY NOT NULL,
  `class_id` text NOT NULL REFERENCES `classes`(`id`) ON DELETE CASCADE,
  `weekday` integer NOT NULL CHECK (`weekday` BETWEEN 0 AND 6),
  `start_time` text NOT NULL,
  `end_time` text NOT NULL,
  `platform_type` text DEFAULT 'OTHER' NOT NULL CHECK (`platform_type` IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')),
  `platform_other_name` text,
  `status` text DEFAULT 'ACTIVE' NOT NULL CHECK (`status` IN ('ACTIVE','DISABLED')),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX `class_weekly_slots_class_status_idx` ON `class_weekly_slots` (`class_id`,`status`);

CREATE TABLE `class_slot_teachers` (
  `slot_id` text NOT NULL REFERENCES `class_weekly_slots`(`id`) ON DELETE CASCADE,
  `teacher_id` text NOT NULL REFERENCES `teachers`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `class_slot_teachers_slot_teacher_unique` ON `class_slot_teachers` (`slot_id`,`teacher_id`);
CREATE INDEX `class_slot_teachers_teacher_idx` ON `class_slot_teachers` (`teacher_id`);

CREATE TABLE `class_slot_provider_mappings` (
  `id` text PRIMARY KEY NOT NULL,
  `slot_id` text NOT NULL REFERENCES `class_weekly_slots`(`id`) ON DELETE CASCADE,
  `provider` text NOT NULL,
  `provider_account_key` text,
  `external_resource_id` text NOT NULL,
  `status` text DEFAULT 'ACTIVE' NOT NULL CHECK (`status` IN ('ACTIVE','DISABLED')),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX `class_slot_provider_slot_provider_unique` ON `class_slot_provider_mappings` (`slot_id`,`provider`);
CREATE UNIQUE INDEX `class_slot_provider_external_unique` ON `class_slot_provider_mappings` (`provider`,`provider_account_key`,`external_resource_id`);

ALTER TABLE `lesson_instances` ADD COLUMN `class_slot_id` text REFERENCES `class_weekly_slots`(`id`) ON DELETE SET NULL;
CREATE INDEX `lesson_instances_slot_date_idx` ON `lesson_instances` (`class_slot_id`,`lesson_date`);
ALTER TABLE `zoom_class_mappings` ADD COLUMN `class_slot_id` text REFERENCES `class_weekly_slots`(`id`) ON DELETE SET NULL;
CREATE INDEX `zoom_class_mappings_slot_idx` ON `zoom_class_mappings` (`class_slot_id`);
