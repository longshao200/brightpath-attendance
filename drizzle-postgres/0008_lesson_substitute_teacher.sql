ALTER TABLE "brightpath"."lesson_instances"
  ADD COLUMN "substitute_teacher_id" text,
  ADD COLUMN "substitute_reason" text;
--> statement-breakpoint
ALTER TABLE "brightpath"."lesson_instances"
  ADD CONSTRAINT "lesson_instances_substitute_teacher_id_teachers_id_fk"
  FOREIGN KEY ("substitute_teacher_id") REFERENCES "brightpath"."teachers"("id")
  ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX "lesson_instances_substitute_teacher_idx"
  ON "brightpath"."lesson_instances" USING btree ("substitute_teacher_id");
