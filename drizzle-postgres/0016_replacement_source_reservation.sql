CREATE UNIQUE INDEX "zoom_booking_requests_live_replacement_source_unique"
ON "brightpath"."zoom_booking_requests" ("class_id", "original_occurrence_date")
WHERE "lesson_type" = 'REPLACEMENT' AND "status" IN ('PENDING', 'BOOKED');
