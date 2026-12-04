-- Google Meet meeting links. Nullable, so every existing Class, Weekly Slot and Lesson is unchanged.
-- Resolution order for display: Lesson, then Weekly Slot, then Class. No row is rewritten.
ALTER TABLE "brightpath"."classes" ADD COLUMN "meeting_url" text;
--> statement-breakpoint
ALTER TABLE "brightpath"."class_weekly_slots" ADD COLUMN "meeting_url" text;
--> statement-breakpoint
ALTER TABLE "brightpath"."lesson_instances" ADD COLUMN "meeting_url" text;
