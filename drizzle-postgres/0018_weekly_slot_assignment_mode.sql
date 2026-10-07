ALTER TABLE "brightpath"."class_weekly_slots"
ADD COLUMN "assignment_mode" text NOT NULL DEFAULT 'LEGACY';
--> statement-breakpoint
ALTER TABLE "brightpath"."class_weekly_slots"
ADD CONSTRAINT "class_weekly_slots_assignment_mode_check"
CHECK ("assignment_mode" IN ('LEGACY', 'FIXED', 'TEAM'));
