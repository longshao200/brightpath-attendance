CREATE TABLE "brightpath"."class_teachers" (
  "class_id" text NOT NULL REFERENCES "brightpath"."classes"("id") ON DELETE CASCADE,
  "teacher_id" text NOT NULL REFERENCES "brightpath"."teachers"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "class_teachers_class_teacher_unique" UNIQUE("class_id","teacher_id")
);
CREATE INDEX "class_teachers_teacher_idx" ON "brightpath"."class_teachers" ("teacher_id");

CREATE TABLE "brightpath"."class_weekly_slots" (
  "id" text PRIMARY KEY NOT NULL,
  "class_id" text NOT NULL REFERENCES "brightpath"."classes"("id") ON DELETE CASCADE,
  "weekday" integer NOT NULL CONSTRAINT "class_weekly_slots_weekday_check" CHECK ("weekday" BETWEEN 0 AND 6),
  "start_time" time NOT NULL,
  "end_time" time NOT NULL,
  "platform_type" text DEFAULT 'OTHER' NOT NULL CONSTRAINT "class_weekly_slots_platform_check" CHECK ("platform_type" IN ('ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER')),
  "platform_other_name" text,
  "status" text DEFAULT 'ACTIVE' NOT NULL CONSTRAINT "class_weekly_slots_status_check" CHECK ("status" IN ('ACTIVE','DISABLED')),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "class_weekly_slots_class_status_idx" ON "brightpath"."class_weekly_slots" ("class_id","status");

CREATE TABLE "brightpath"."class_slot_teachers" (
  "slot_id" text NOT NULL REFERENCES "brightpath"."class_weekly_slots"("id") ON DELETE CASCADE,
  "teacher_id" text NOT NULL REFERENCES "brightpath"."teachers"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "class_slot_teachers_slot_teacher_unique" UNIQUE("slot_id","teacher_id")
);
CREATE INDEX "class_slot_teachers_teacher_idx" ON "brightpath"."class_slot_teachers" ("teacher_id");

CREATE TABLE "brightpath"."class_slot_provider_mappings" (
  "id" text PRIMARY KEY NOT NULL,
  "slot_id" text NOT NULL REFERENCES "brightpath"."class_weekly_slots"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  "provider_account_key" text,
  "external_resource_id" text NOT NULL,
  "status" text DEFAULT 'ACTIVE' NOT NULL CONSTRAINT "class_slot_provider_status_check" CHECK ("status" IN ('ACTIVE','DISABLED')),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "class_slot_provider_slot_provider_unique" UNIQUE("slot_id","provider"),
  CONSTRAINT "class_slot_provider_external_unique" UNIQUE("provider","provider_account_key","external_resource_id")
);

ALTER TABLE "brightpath"."lesson_instances" ADD COLUMN "class_slot_id" text REFERENCES "brightpath"."class_weekly_slots"("id") ON DELETE SET NULL;
CREATE INDEX "lesson_instances_slot_date_idx" ON "brightpath"."lesson_instances" ("class_slot_id","lesson_date");
ALTER TABLE "brightpath"."zoom_class_mappings" ADD COLUMN "class_slot_id" text REFERENCES "brightpath"."class_weekly_slots"("id") ON DELETE SET NULL;
CREATE INDEX "zoom_class_mappings_slot_idx" ON "brightpath"."zoom_class_mappings" ("class_slot_id");
