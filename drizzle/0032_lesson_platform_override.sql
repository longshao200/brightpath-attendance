-- Lesson-level Platform override for one-off Replacement / Extra lessons.
-- NULL means "inherit the Weekly Slot / Class Platform"; existing rows stay NULL.
ALTER TABLE `lesson_instances` ADD COLUMN `platform_type` text;
--> statement-breakpoint
ALTER TABLE `lesson_instances` ADD COLUMN `platform_other_name` text;
--> statement-breakpoint
ALTER TABLE `zoom_booking_requests` ADD COLUMN `original_platform_type` text;
--> statement-breakpoint
CREATE TRIGGER `lesson_instances_platform_insert_check`
BEFORE INSERT ON `lesson_instances` WHEN (NEW.`platform_type` IS NOT NULL AND NEW.`platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER'))
  OR (NEW.`platform_type` IS NOT NULL AND NEW.`type` = 'REGULAR')
  OR (NEW.`platform_type` IS NULL AND NEW.`platform_other_name` IS NOT NULL)
  OR (NEW.`platform_type` = 'OTHER' AND trim(COALESCE(NEW.`platform_other_name`, '')) = '')
  OR (NEW.`platform_type` IS NOT NULL AND NEW.`platform_type` != 'OTHER' AND NEW.`platform_other_name` IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'invalid lesson platform'); END;
--> statement-breakpoint
CREATE TRIGGER `lesson_instances_platform_update_check`
BEFORE UPDATE OF `platform_type`, `platform_other_name`, `type` ON `lesson_instances` WHEN (NEW.`platform_type` IS NOT NULL AND NEW.`platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER'))
  OR (NEW.`platform_type` IS NOT NULL AND NEW.`type` = 'REGULAR')
  OR (NEW.`platform_type` IS NULL AND NEW.`platform_other_name` IS NOT NULL)
  OR (NEW.`platform_type` = 'OTHER' AND trim(COALESCE(NEW.`platform_other_name`, '')) = '')
  OR (NEW.`platform_type` IS NOT NULL AND NEW.`platform_type` != 'OTHER' AND NEW.`platform_other_name` IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'invalid lesson platform'); END;
--> statement-breakpoint
CREATE TRIGGER `zoom_booking_requests_original_platform_insert_check`
BEFORE INSERT ON `zoom_booking_requests` WHEN NEW.`original_platform_type` IS NOT NULL AND NEW.`original_platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')
BEGIN SELECT RAISE(ABORT, 'invalid original platform'); END;
--> statement-breakpoint
CREATE TRIGGER `zoom_booking_requests_original_platform_update_check`
BEFORE UPDATE OF `original_platform_type` ON `zoom_booking_requests` WHEN NEW.`original_platform_type` IS NOT NULL AND NEW.`original_platform_type` NOT IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')
BEGIN SELECT RAISE(ABORT, 'invalid original platform'); END;
