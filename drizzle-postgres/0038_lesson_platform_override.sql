-- Lesson-level Platform override for one-off Replacement / Extra lessons.
-- NULL means "inherit the Weekly Slot / Class Platform"; existing rows stay NULL (no rewrite, no backfill).
ALTER TABLE brightpath.lesson_instances ADD COLUMN platform_type text;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances ADD COLUMN platform_other_name text;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD COLUMN original_platform_type text;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances ADD CONSTRAINT lesson_instances_platform_check CHECK (
  (platform_type IS NULL AND platform_other_name IS NULL)
  OR (type IN ('REPLACEMENT','EXTRA') AND platform_type IS NOT NULL AND platform_type IN ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS') AND platform_other_name IS NULL)
  OR (type IN ('REPLACEMENT','EXTRA') AND platform_type IS NOT NULL AND platform_type = 'OTHER' AND platform_other_name IS NOT NULL AND length(trim(platform_other_name)) > 0)
) NOT VALID;
--> statement-breakpoint
ALTER TABLE brightpath.lesson_instances VALIDATE CONSTRAINT lesson_instances_platform_check;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests ADD CONSTRAINT zoom_booking_requests_original_platform_check CHECK (
  original_platform_type IS NULL OR original_platform_type IN ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER')
) NOT VALID;
--> statement-breakpoint
ALTER TABLE brightpath.zoom_booking_requests VALIDATE CONSTRAINT zoom_booking_requests_original_platform_check;
