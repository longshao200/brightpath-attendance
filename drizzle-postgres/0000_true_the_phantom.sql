CREATE SCHEMA "brightpath";
--> statement-breakpoint
CREATE TABLE "brightpath"."accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"username_normalized" text NOT NULL,
	"password_hash" text NOT NULL,
	"password_salt" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"teacher_id" text,
	"session_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_role_check" CHECK ("brightpath"."accounts"."role" in ('MAIN_ADMIN', 'TEACHER')),
	CONSTRAINT "accounts_status_check" CHECK ("brightpath"."accounts"."status" in ('ACTIVE', 'DISABLED')),
	CONSTRAINT "accounts_session_version_check" CHECK ("brightpath"."accounts"."session_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "brightpath"."activation_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"teacher_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brightpath"."attendance_records" (
	"id" text PRIMARY KEY NOT NULL,
	"attendance_session_id" text NOT NULL,
	"student_id" text NOT NULL,
	"class_id" text NOT NULL,
	"student_name_snapshot" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"method" text,
	"check_in_time" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_records_status_check" CHECK ("brightpath"."attendance_records"."status" in ('PENDING', 'PRESENT', 'ABSENT', 'LEAVE', 'LATE')),
	CONSTRAINT "attendance_records_method_check" CHECK ("brightpath"."attendance_records"."method" is null or "brightpath"."attendance_records"."method" in ('QR', 'MANUAL_CORRECTION', 'FINALIZED'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."attendance_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"lesson_instance_id" text NOT NULL,
	"class_id" text NOT NULL,
	"teacher_id" text,
	"qr_token_hash" text NOT NULL,
	"qr_access_code" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"lesson_note" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "attendance_sessions_status_check" CHECK ("brightpath"."attendance_sessions"."status" in ('OPEN', 'CLOSED', 'VOID'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text,
	"action" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"metadata" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brightpath"."auth_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"session_version" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_sessions_version_check" CHECK ("brightpath"."auth_sessions"."session_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "brightpath"."classes" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"subject" text NOT NULL,
	"teacher_id" text,
	"previous_teacher_id" text,
	"weekly_day" integer NOT NULL,
	"start_date" date NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"location" text,
	"notes" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "classes_weekly_day_check" CHECK ("brightpath"."classes"."weekly_day" between 0 and 6),
	CONSTRAINT "classes_time_order_check" CHECK ("brightpath"."classes"."end_time" > "brightpath"."classes"."start_time"),
	CONSTRAINT "classes_status_check" CHECK ("brightpath"."classes"."status" in ('ACTIVE', 'REMOVED', 'ARCHIVED'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."enrolments" (
	"id" text PRIMARY KEY NOT NULL,
	"class_id" text NOT NULL,
	"student_id" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"enrolled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "enrolments_status_check" CHECK ("brightpath"."enrolments"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."lesson_instances" (
	"id" text PRIMARY KEY NOT NULL,
	"class_id" text NOT NULL,
	"teacher_id" text,
	"type" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"lesson_date" date NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"original_occurrence_date" date,
	"replaces_lesson_id" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_instances_type_check" CHECK ("brightpath"."lesson_instances"."type" in ('REGULAR', 'REPLACEMENT', 'EXTRA')),
	CONSTRAINT "lesson_instances_status_check" CHECK ("brightpath"."lesson_instances"."status" in ('ACTIVE', 'REPLACED', 'COMPLETED', 'CANCELLED')),
	CONSTRAINT "lesson_instances_time_order_check" CHECK ("brightpath"."lesson_instances"."end_time" > "brightpath"."lesson_instances"."start_time")
);
--> statement-breakpoint
CREATE TABLE "brightpath"."students" (
	"id" text PRIMARY KEY NOT NULL,
	"english_full_name" text NOT NULL,
	"normalized_english_name" text NOT NULL,
	"preferred_name" text,
	"phone" text,
	"guardian_name" text,
	"guardian_contact" text,
	"school" text,
	"level" text,
	"notes" text,
	"created_by_account_id" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "students_status_check" CHECK ("brightpath"."students"."status" in ('ACTIVE', 'ARCHIVED'))
);
--> statement-breakpoint
CREATE TABLE "brightpath"."teachers" (
	"id" text PRIMARY KEY NOT NULL,
	"english_name" text NOT NULL,
	"chinese_name" text,
	"email" text NOT NULL,
	"phone" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teachers_status_check" CHECK ("brightpath"."teachers"."status" in ('PENDING', 'ACTIVE', 'DISABLED'))
);
--> statement-breakpoint
ALTER TABLE "brightpath"."accounts" ADD CONSTRAINT "accounts_teacher_id_teachers_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."activation_tokens" ADD CONSTRAINT "activation_tokens_teacher_id_teachers_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_records" ADD CONSTRAINT "attendance_records_attendance_session_id_attendance_sessions_id_fk" FOREIGN KEY ("attendance_session_id") REFERENCES "brightpath"."attendance_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_records" ADD CONSTRAINT "attendance_records_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "brightpath"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_records" ADD CONSTRAINT "attendance_records_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "brightpath"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_sessions" ADD CONSTRAINT "attendance_sessions_lesson_instance_id_lesson_instances_id_fk" FOREIGN KEY ("lesson_instance_id") REFERENCES "brightpath"."lesson_instances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_sessions" ADD CONSTRAINT "attendance_sessions_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "brightpath"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."attendance_sessions" ADD CONSTRAINT "attendance_sessions_teacher_id_teachers_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."audit_logs" ADD CONSTRAINT "audit_logs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "brightpath"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."auth_sessions" ADD CONSTRAINT "auth_sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "brightpath"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."classes" ADD CONSTRAINT "classes_teacher_id_teachers_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."classes" ADD CONSTRAINT "classes_previous_teacher_id_teachers_id_fk" FOREIGN KEY ("previous_teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."enrolments" ADD CONSTRAINT "enrolments_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "brightpath"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."enrolments" ADD CONSTRAINT "enrolments_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "brightpath"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."lesson_instances" ADD CONSTRAINT "lesson_instances_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "brightpath"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."lesson_instances" ADD CONSTRAINT "lesson_instances_teacher_id_teachers_id_fk" FOREIGN KEY ("teacher_id") REFERENCES "brightpath"."teachers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brightpath"."students" ADD CONSTRAINT "students_created_by_account_id_accounts_id_fk" FOREIGN KEY ("created_by_account_id") REFERENCES "brightpath"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_username_unique" ON "brightpath"."accounts" USING btree ("username_normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_teacher_unique" ON "brightpath"."accounts" USING btree ("teacher_id");--> statement-breakpoint
CREATE UNIQUE INDEX "activation_tokens_token_unique" ON "brightpath"."activation_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "activation_tokens_teacher_idx" ON "brightpath"."activation_tokens" USING btree ("teacher_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_records_session_student_unique" ON "brightpath"."attendance_records" USING btree ("attendance_session_id","student_id");--> statement-breakpoint
CREATE INDEX "attendance_records_student_idx" ON "brightpath"."attendance_records" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "attendance_records_class_idx" ON "brightpath"."attendance_records" USING btree ("class_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_sessions_lesson_unique" ON "brightpath"."attendance_sessions" USING btree ("lesson_instance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_sessions_qr_unique" ON "brightpath"."attendance_sessions" USING btree ("qr_token_hash");--> statement-breakpoint
CREATE INDEX "attendance_sessions_class_idx" ON "brightpath"."attendance_sessions" USING btree ("class_id");--> statement-breakpoint
CREATE INDEX "attendance_sessions_teacher_idx" ON "brightpath"."attendance_sessions" USING btree ("teacher_id");--> statement-breakpoint
CREATE INDEX "audit_logs_account_idx" ON "brightpath"."audit_logs" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_sessions_token_unique" ON "brightpath"."auth_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "auth_sessions_account_idx" ON "brightpath"."auth_sessions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "classes_teacher_idx" ON "brightpath"."classes" USING btree ("teacher_id");--> statement-breakpoint
CREATE INDEX "classes_previous_teacher_idx" ON "brightpath"."classes" USING btree ("previous_teacher_id");--> statement-breakpoint
CREATE UNIQUE INDEX "enrolments_class_student_unique" ON "brightpath"."enrolments" USING btree ("class_id","student_id");--> statement-breakpoint
CREATE INDEX "enrolments_student_idx" ON "brightpath"."enrolments" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "lesson_instances_class_date_idx" ON "brightpath"."lesson_instances" USING btree ("class_id","lesson_date");--> statement-breakpoint
CREATE INDEX "lesson_instances_replacement_idx" ON "brightpath"."lesson_instances" USING btree ("class_id","original_occurrence_date");--> statement-breakpoint
CREATE INDEX "students_name_idx" ON "brightpath"."students" USING btree ("normalized_english_name");--> statement-breakpoint
CREATE INDEX "students_creator_idx" ON "brightpath"."students" USING btree ("created_by_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teachers_email_unique" ON "brightpath"."teachers" USING btree ("email");
--> statement-breakpoint
REVOKE ALL ON SCHEMA "brightpath" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "brightpath" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON SCHEMA "brightpath" FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "brightpath" FROM anon, authenticated;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA "brightpath" REVOKE ALL ON TABLES FROM PUBLIC;
