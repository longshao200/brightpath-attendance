ALTER TABLE brightpath.zoom_booking_requests ADD COLUMN original_lesson_id text;
--> statement-breakpoint
DROP INDEX brightpath.zoom_booking_requests_live_replacement_source_unique;
--> statement-breakpoint
CREATE UNIQUE INDEX zoom_booking_requests_live_replacement_source_unique ON brightpath.zoom_booking_requests (class_id, original_lesson_id) WHERE lesson_type = 'REPLACEMENT' AND status IN ('PENDING', 'BOOKED') AND original_lesson_id IS NOT NULL;
