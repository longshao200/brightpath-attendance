ALTER TABLE `class_weekly_slots` ADD COLUMN `assignment_mode` text NOT NULL DEFAULT 'LEGACY';
--> statement-breakpoint
CREATE TRIGGER `class_weekly_slots_assignment_mode_insert_check`
BEFORE INSERT ON `class_weekly_slots` WHEN NEW.`assignment_mode` NOT IN ('LEGACY','FIXED','TEAM')
BEGIN SELECT RAISE(ABORT, 'invalid weekly slot assignment mode'); END;
--> statement-breakpoint
CREATE TRIGGER `class_weekly_slots_assignment_mode_update_check`
BEFORE UPDATE OF `assignment_mode` ON `class_weekly_slots` WHEN NEW.`assignment_mode` NOT IN ('LEGACY','FIXED','TEAM')
BEGIN SELECT RAISE(ABORT, 'invalid weekly slot assignment mode'); END;
