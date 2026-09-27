ALTER TABLE `lesson_instances` ADD `substitute_teacher_id` text REFERENCES teachers(id);
--> statement-breakpoint
ALTER TABLE `lesson_instances` ADD `substitute_reason` text;
--> statement-breakpoint
CREATE INDEX `lesson_instances_substitute_teacher_idx` ON `lesson_instances` (`substitute_teacher_id`);
