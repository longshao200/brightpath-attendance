CREATE TABLE "brightpath"."system_recovery_points" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "status" text DEFAULT 'CREATING' NOT NULL,
  "schema_version" text NOT NULL,
  "application_version" text NOT NULL,
  "source_environment" text NOT NULL,
  "storage_key" text NOT NULL,
  "checksum_sha256" text,
  "manifest_hash_sha256" text,
  "size_bytes" integer,
  "record_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "retention_tier" text NOT NULL,
  "retain_until" timestamp with time zone,
  "validation_status" text DEFAULT 'PENDING' NOT NULL,
  "failure_reason" text,
  "trigger_type" text DEFAULT 'SCHEDULED' NOT NULL,
  CONSTRAINT "system_recovery_points_status_check" CHECK ("status" in ('CREATING','HEALTHY','FAILED')),
  CONSTRAINT "system_recovery_points_validation_check" CHECK ("validation_status" in ('PENDING','PASS','FAIL')),
  CONSTRAINT "system_recovery_points_retention_check" CHECK ("retention_tier" in ('HALF_HOURLY','DAILY','WEEKLY','EMERGENCY'))
);
--> statement-breakpoint
CREATE INDEX "system_recovery_points_completed_idx" ON "brightpath"."system_recovery_points" USING btree ("status","completed_at");
--> statement-breakpoint
CREATE TABLE "brightpath"."system_recovery_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "recovery_point_id" text REFERENCES "brightpath"."system_recovery_points"("id") ON DELETE SET NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  "status" text DEFAULT 'RUNNING' NOT NULL,
  "failure_reason" text,
  CONSTRAINT "system_recovery_jobs_status_check" CHECK ("status" in ('RUNNING','COMPLETED','FAILED','SKIPPED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "system_recovery_jobs_single_running_idx" ON "brightpath"."system_recovery_jobs" ((1)) WHERE "status"='RUNNING';
--> statement-breakpoint
CREATE TABLE "brightpath"."system_restore_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "recovery_point_id" text NOT NULL REFERENCES "brightpath"."system_recovery_points"("id"),
  "requested_by_account_id" text REFERENCES "brightpath"."accounts"("id") ON DELETE SET NULL,
  "scope" jsonb NOT NULL,
  "phase" text DEFAULT 'PREPARING' NOT NULL,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "result" text,
  "failure_reason" text,
  "safety_snapshot_id" text REFERENCES "brightpath"."system_recovery_points"("id"),
  "validation_summary" jsonb,
  CONSTRAINT "system_restore_jobs_phase_check" CHECK ("phase" in ('PREPARING','CREATING_SAFETY_SNAPSHOT','VALIDATING_BACKUP','RESTORING','VALIDATING_RESTORE','COMPLETED','FAILED'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."system_recovery_audit" (
  "id" text PRIMARY KEY NOT NULL,
  "action" text NOT NULL,
  "main_admin_account_id" text REFERENCES "brightpath"."accounts"("id") ON DELETE SET NULL,
  "recovery_point_id" text REFERENCES "brightpath"."system_recovery_points"("id") ON DELETE SET NULL,
  "restore_scope" jsonb,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "result" text,
  "failure_reason" text,
  "safety_snapshot_id" text REFERENCES "brightpath"."system_recovery_points"("id") ON DELETE SET NULL
);
