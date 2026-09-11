ALTER TABLE "brightpath"."classes" DROP CONSTRAINT "classes_time_order_check";--> statement-breakpoint
ALTER TABLE "brightpath"."lesson_instances" DROP CONSTRAINT "lesson_instances_time_order_check";--> statement-breakpoint
CREATE INDEX "lesson_instances_teacher_idx" ON "brightpath"."lesson_instances" USING btree ("teacher_id");