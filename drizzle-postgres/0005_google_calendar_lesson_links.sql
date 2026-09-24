CREATE TABLE "brightpath"."lesson_calendar_links" (
  "id" text PRIMARY KEY NOT NULL,
  "lesson_instance_id" text NOT NULL REFERENCES "brightpath"."lesson_instances"("id"),
  "teacher_id" text NOT NULL REFERENCES "brightpath"."teachers"("id"),
  "provider" text DEFAULT 'GOOGLE' NOT NULL,
  "google_calendar_id" text NOT NULL,
  "google_event_id" text,
  "sync_status" text DEFAULT 'PENDING' NOT NULL,
  "last_synced_at" timestamp with time zone,
  "last_error_code" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lesson_calendar_links_provider_check" CHECK ("provider" IN ('GOOGLE')),
  CONSTRAINT "lesson_calendar_links_status_check" CHECK ("sync_status" IN ('PENDING', 'SYNCED', 'FAILED'))
);
CREATE UNIQUE INDEX "lesson_calendar_links_lesson_provider_unique"
  ON "brightpath"."lesson_calendar_links" ("lesson_instance_id", "provider");
CREATE INDEX "lesson_calendar_links_teacher_idx"
  ON "brightpath"."lesson_calendar_links" ("teacher_id");
