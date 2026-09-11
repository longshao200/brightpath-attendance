ALTER TABLE `students` ADD `created_by_account_id` text REFERENCES accounts(id);--> statement-breakpoint
CREATE INDEX `students_creator_idx` ON `students` (`created_by_account_id`);