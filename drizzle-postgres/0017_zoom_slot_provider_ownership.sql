DROP INDEX IF EXISTS "brightpath"."zoom_class_mappings_linked_class_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX "zoom_class_mappings_linked_legacy_class_unique" ON "brightpath"."zoom_class_mappings" ("class_id") WHERE "disposition"='LINKED' AND "class_slot_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "zoom_class_mappings_linked_slot_unique" ON "brightpath"."zoom_class_mappings" ("class_slot_id") WHERE "disposition"='LINKED' AND "class_slot_id" IS NOT NULL;
