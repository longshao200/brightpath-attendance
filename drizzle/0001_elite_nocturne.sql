ALTER TABLE `classes` ADD `previous_teacher_id` text REFERENCES teachers(id);--> statement-breakpoint
CREATE INDEX `classes_previous_teacher_idx` ON `classes` (`previous_teacher_id`);