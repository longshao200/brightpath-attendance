CREATE TABLE "brightpath"."recovery_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"snapshot_version" integer DEFAULT 1 NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"deleted_by_account_id" text,
	"deleted_by_role" text NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"restore_status" text DEFAULT 'AVAILABLE' NOT NULL,
	"restored_at" timestamp with time zone,
	"restored_by_account_id" text,
	"calendar_cleanup_status" text DEFAULT 'NOT_REQUIRED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recovery_snapshots_entity_type_check" CHECK ("entity_type" in ('CLASS', 'STUDENT')),
	CONSTRAINT "recovery_snapshots_restore_status_check" CHECK ("restore_status" in ('AVAILABLE', 'RESTORING', 'RESTORED', 'DELETE_FAILED')),
	CONSTRAINT "recovery_snapshots_cleanup_status_check" CHECK ("calendar_cleanup_status" in ('PENDING', 'SUCCESS', 'PARTIAL', 'FAILED', 'NOT_REQUIRED'))
);
--> statement-breakpoint
ALTER TABLE "brightpath"."recovery_snapshots" ADD CONSTRAINT "recovery_snapshots_deleted_by_account_id_accounts_id_fk" FOREIGN KEY ("deleted_by_account_id") REFERENCES "brightpath"."accounts"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "brightpath"."recovery_snapshots" ADD CONSTRAINT "recovery_snapshots_restored_by_account_id_accounts_id_fk" FOREIGN KEY ("restored_by_account_id") REFERENCES "brightpath"."accounts"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "recovery_snapshots_available_idx" ON "brightpath"."recovery_snapshots" USING btree ("restore_status", "expires_at");
--> statement-breakpoint
CREATE INDEX "recovery_snapshots_entity_idx" ON "brightpath"."recovery_snapshots" USING btree ("entity_type", "entity_id");
