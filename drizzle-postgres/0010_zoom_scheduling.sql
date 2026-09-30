-- Additive BrightPath-only Zoom scheduling. No provider credentials or API objects are involved.
ALTER TABLE "brightpath"."teachers" ADD COLUMN "zoom_scheduling_enabled" integer DEFAULT 0 NOT NULL;
CREATE TABLE "brightpath"."zoom_booking_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "class_id" text NOT NULL REFERENCES "brightpath"."classes"("id"),
  "teacher_id" text NOT NULL REFERENCES "brightpath"."teachers"("id"),
  "lesson_type" text NOT NULL CHECK ("lesson_type" IN ('REPLACEMENT','EXTRA')),
  "lesson_date" date NOT NULL,
  "start_time" time NOT NULL,
  "end_time" time NOT NULL,
  "original_occurrence_date" date,
  "notes" text,
  "status" text DEFAULT 'PENDING' NOT NULL CHECK ("status" IN ('PENDING','BOOKED','REJECTED','CANCELLED')),
  "provider_status" text DEFAULT 'DISABLED' NOT NULL CHECK ("provider_status" IN ('DISABLED')),
  "approved_lesson_id" text REFERENCES "brightpath"."lesson_instances"("id"),
  "reviewed_by_account_id" text REFERENCES "brightpath"."accounts"("id"),
  "reviewed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX "zoom_booking_requests_schedule_idx" ON "brightpath"."zoom_booking_requests" ("lesson_date","status");
CREATE INDEX "zoom_booking_requests_teacher_idx" ON "brightpath"."zoom_booking_requests" ("teacher_id");
