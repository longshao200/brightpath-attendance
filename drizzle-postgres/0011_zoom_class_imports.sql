CREATE TABLE "brightpath"."zoom_class_mappings" (
  "zoom_meeting_id" text PRIMARY KEY NOT NULL,
  "class_id" text REFERENCES "brightpath"."classes"("id"),
  "zoom_host_id" text,
  "zoom_topic_snapshot" text,
  "disposition" text NOT NULL CHECK ("disposition" IN ('LINKED','IGNORED')),
  "reconciliation_state" text DEFAULT 'MATCHED' NOT NULL CHECK ("reconciliation_state" IN ('MATCHED','SCHEDULE_MISMATCH','UNSUPPORTED_RECURRENCE')),
  "acted_by_account_id" text REFERENCES "brightpath"."accounts"("id"),
  "last_seen_at" timestamptz DEFAULT now() NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "zoom_class_mappings_disposition_class_check" CHECK (("disposition"='LINKED' AND "class_id" IS NOT NULL) OR ("disposition"='IGNORED' AND "class_id" IS NULL))
);
CREATE INDEX "zoom_class_mappings_class_idx" ON "brightpath"."zoom_class_mappings" ("class_id");
