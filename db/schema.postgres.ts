import { sql } from "drizzle-orm";
import {
  check,
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const brightpath = pgSchema("brightpath");

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
};

export const teachers = brightpath.table("teachers", {
  id: text("id").primaryKey(),
  qrExpiryMinutes: integer("qr_expiry_minutes").notNull().default(0),
  englishName: text("english_name").notNull(),
  chineseName: text("chinese_name"),
  email: text("email").notNull(),
  phone: text("phone"),
  status: text("status").notNull().default("PENDING_ACTIVATION"),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true, mode: "string" }),
  ...timestamps,
}, (table) => [
  uniqueIndex("teachers_email_unique").on(table.email),
  check("teachers_qr_expiry_minutes_check", sql`${table.qrExpiryMinutes} in (0,5,10,15,20,30)`),
  check("teachers_status_check", sql`${table.status} in ('PENDING_ACTIVATION', 'ACTIVE', 'DISABLED')`),
]);

export const emailDeliveries = brightpath.table("email_deliveries", {
  id: text("id").primaryKey(), occurrenceKey: text("occurrence_key").notNull(), reminderType: text("reminder_type").notNull(), recipientEmail: text("recipient_email").notNull(), status: text("status").notNull(), scheduledFor: timestamp("scheduled_for", { withTimezone: true, mode: "string" }).notNull(), attemptCount: integer("attempt_count").notNull().default(1), lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(), sentAt: timestamp("sent_at", { withTimezone: true, mode: "string" }), providerMessageId: text("provider_message_id"), errorMessage: text("error_message"), createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [uniqueIndex("email_deliveries_occurrence_reminder_unique").on(table.occurrenceKey, table.reminderType), index("email_deliveries_retry_idx").on(table.status, table.scheduledFor)]);

export const accounts = brightpath.table("accounts", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  usernameNormalized: text("username_normalized").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  role: text("role").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  teacherId: text("teacher_id").references(() => teachers.id),
  recoveryEmail: text("recovery_email"),
  sessionVersion: integer("session_version").notNull().default(1),
  ...timestamps,
}, (table) => [
  uniqueIndex("accounts_username_unique").on(table.usernameNormalized),
  uniqueIndex("accounts_teacher_unique").on(table.teacherId),
  check("accounts_role_check", sql`${table.role} in ('MAIN_ADMIN', 'TEACHER')`),
  check("accounts_status_check", sql`${table.status} in ('ACTIVE', 'DISABLED')`),
  check("accounts_session_version_check", sql`${table.sessionVersion} >= 1`),
]);

export const authSessions = brightpath.table("auth_sessions", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  tokenHash: text("token_hash").notNull(),
  sessionVersion: integer("session_version").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("auth_sessions_token_unique").on(table.tokenHash),
  index("auth_sessions_account_idx").on(table.accountId),
  check("auth_sessions_version_check", sql`${table.sessionVersion} >= 1`),
]);

// Deliberately no Teacher FK: a completed removal keeps only its opaque identity receipt.
export const teacherPermanentRemovals = brightpath.table("teacher_permanent_removals", {
  teacherId: text("teacher_id").primaryKey(),
  operationId: text("operation_id").notNull(),
  confirmedStatus: text("confirmed_status").notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [check("teacher_permanent_removals_status_check", sql`${table.confirmedStatus} = 'DISABLED'`)]);

export const teacherAccessEmailAttempts = brightpath.table("teacher_access_email_attempts", {
  teacherId: text("teacher_id").primaryKey().references(() => teachers.id, { onDelete: "cascade" }),
  attemptId: text("attempt_id").notNull(),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: "string" }).notNull(),
  status: text("status").notNull(),
  emailType: text("email_type").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  providerMessageId: text("provider_message_id"),
  providerStatus: integer("provider_status"),
  errorCode: text("error_code"),
});

export const activationTokens = brightpath.table("activation_tokens", {
  id: text("id").primaryKey(),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("activation_tokens_token_unique").on(table.tokenHash),
  index("activation_tokens_teacher_idx").on(table.teacherId),
]);

export const googleCalendarOauthStates = brightpath.table("google_calendar_oauth_states", {
  id: text("id").primaryKey(),
  stateHash: text("state_hash").notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  sessionTokenHash: text("session_token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [uniqueIndex("google_calendar_oauth_states_hash_unique").on(table.stateHash)]);

export const teacherCalendarConnections = brightpath.table("teacher_calendar_connections", {
  id: text("id").primaryKey(),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  provider: text("provider").notNull().default("GOOGLE"),
  googleAccountEmail: text("google_account_email"),
  calendarId: text("calendar_id").notNull().default("primary"),
  calendarName: text("calendar_name"),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true, mode: "string" }),
  calendarSyncDefaultEnabled: integer("calendar_sync_default_enabled").notNull().default(1),
  ...timestamps,
}, (table) => [uniqueIndex("teacher_calendar_connections_teacher_unique").on(table.teacherId)]);

export const passwordResetTokens = brightpath.table("password_reset_tokens", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("password_reset_tokens_token_unique").on(table.tokenHash),
  index("password_reset_tokens_account_idx").on(table.accountId),
]);

export const students = brightpath.table("students", {
  id: text("id").primaryKey(),
  englishFullName: text("english_full_name").notNull(),
  normalizedEnglishName: text("normalized_english_name").notNull(),
  preferredName: text("preferred_name"),
  phone: text("phone"),
  fatherPhone: text("father_phone"),
  motherPhone: text("mother_phone"),
  guardianName: text("guardian_name"),
  guardianContact: text("guardian_contact"),
  school: text("school"),
  level: text("level"),
  notes: text("notes"),
  createdByAccountId: text("created_by_account_id").references(() => accounts.id),
  status: text("status").notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  index("students_name_idx").on(table.normalizedEnglishName),
  index("students_creator_idx").on(table.createdByAccountId),
  check("students_status_check", sql`${table.status} in ('ACTIVE', 'ARCHIVED')`),
]);

export const classes = brightpath.table("classes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  teacherId: text("teacher_id").references(() => teachers.id),
  previousTeacherId: text("previous_teacher_id").references(() => teachers.id),
  weeklyDay: integer("weekly_day").notNull(),
  startDate: date("start_date", { mode: "string" }).notNull(),
  startTime: time("start_time", { withTimezone: false }).notNull(),
  endTime: time("end_time", { withTimezone: false }).notNull(),
  location: text("location"),
  platformType: text("platform_type").notNull().default("OTHER"),
  platformOtherName: text("platform_other_name"),
  calendarSyncEnabled: integer("calendar_sync_enabled").notNull().default(1),
  notes: text("notes"),
  status: text("status").notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  index("classes_teacher_idx").on(table.teacherId),
  index("classes_previous_teacher_idx").on(table.previousTeacherId),
  check("classes_weekly_day_check", sql`${table.weeklyDay} between 0 and 6`),
  check("classes_status_check", sql`${table.status} in ('ACTIVE', 'REMOVED', 'ARCHIVED')`),
  check("classes_platform_type_check", sql`${table.platformType} in ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER')`),
]);

export const classTeachers = brightpath.table("class_teachers", {
  displayOrder: integer("display_order"),
  classId: text("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  teacherId: text("teacher_id").notNull().references(() => teachers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [uniqueIndex("class_teachers_class_teacher_unique").on(table.classId, table.teacherId), index("class_teachers_teacher_idx").on(table.teacherId)]);

export const classWeeklySlots = brightpath.table("class_weekly_slots", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  weekday: integer("weekday").notNull(),
  startDate: date("start_date", { mode: "string" }),
  endDate: date("end_date", { mode: "string" }),
  startTime: time("start_time", { withTimezone: false }).notNull(),
  endTime: time("end_time", { withTimezone: false }).notNull(),
  assignmentMode: text("assignment_mode").notNull().default("LEGACY"),
  platformType: text("platform_type").notNull().default("OTHER"),
  platformOtherName: text("platform_other_name"),
  // Google Meet code (abc-defg-hij) for a GOOGLE_MEET slot; null when none is saved.
  meetCode: text("meet_code"),
  status: text("status").notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  index("class_weekly_slots_class_status_idx").on(table.classId, table.status),
  check("class_weekly_slots_assignment_mode_check", sql`${table.assignmentMode} in ('LEGACY', 'FIXED', 'TEAM')`),
  check("class_weekly_slots_weekday_check", sql`${table.weekday} between 0 and 6`),
  check("class_weekly_slots_status_check", sql`${table.status} in ('ACTIVE', 'DISABLED')`),
  check("class_weekly_slots_platform_check", sql`${table.platformType} in ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER')`),
  check("class_weekly_slots_meet_code_check", sql`${table.meetCode} is null or ${table.meetCode} ~ '^[a-z]{3}-[a-z]{4}-[a-z]{3}$'`),
]);

export const classSlotTeachers = brightpath.table("class_slot_teachers", {
  slotId: text("slot_id").notNull().references(() => classWeeklySlots.id, { onDelete: "cascade" }),
  teacherId: text("teacher_id").notNull().references(() => teachers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [uniqueIndex("class_slot_teachers_slot_teacher_unique").on(table.slotId, table.teacherId), index("class_slot_teachers_teacher_idx").on(table.teacherId)]);

export const classSlotProviderMappings = brightpath.table("class_slot_provider_mappings", {
  id: text("id").primaryKey(),
  slotId: text("slot_id").notNull().references(() => classWeeklySlots.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  providerAccountKey: text("provider_account_key"),
  externalResourceId: text("external_resource_id").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  uniqueIndex("class_slot_provider_slot_provider_unique").on(table.slotId, table.provider),
  uniqueIndex("class_slot_provider_external_unique").on(table.provider, table.providerAccountKey, table.externalResourceId),
  check("class_slot_provider_status_check", sql`${table.status} in ('ACTIVE', 'DISABLED')`),
]);

export const enrolments = brightpath.table("enrolments", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id),
  studentId: text("student_id").notNull().references(() => students.id),
  status: text("status").notNull().default("ACTIVE"),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true, mode: "string" }),
}, (table) => [
  uniqueIndex("enrolments_class_student_unique").on(table.classId, table.studentId),
  index("enrolments_student_idx").on(table.studentId),
  check("enrolments_status_check", sql`${table.status} in ('ACTIVE', 'INACTIVE')`),
]);

export const lessonInstances = brightpath.table("lesson_instances", {
  id: text("id").primaryKey(),
  qrRevision: integer("qr_revision").notNull().default(0),
  classId: text("class_id").notNull().references(() => classes.id),
  classSlotId: text("class_slot_id").references(() => classWeeklySlots.id, { onDelete: "set null" }),
  teacherId: text("teacher_id").references(() => teachers.id),
  substituteTeacherId: text("substitute_teacher_id").references(() => teachers.id),
  substituteReason: text("substitute_reason"),
  type: text("type").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  lessonDate: date("lesson_date", { mode: "string" }).notNull(),
  startTime: time("start_time", { withTimezone: false }).notNull(),
  endTime: time("end_time", { withTimezone: false }).notNull(),
  originalOccurrenceDate: date("original_occurrence_date", { mode: "string" }),
  replacesLessonId: text("replaces_lesson_id"),
  reason: text("reason"),
  calendarSyncEnabled: integer("calendar_sync_enabled").notNull().default(1),
  // NULL inherits the Weekly Slot / Class Platform; only one-off Replacement / Extra lessons store an override.
  platformType: text("platform_type"),
  platformOtherName: text("platform_other_name"),
  // 1 = whole saved Teaching Team is responsible for this one-off Extra / Replacement (teacher_id stays NULL).
  teamAssignment: integer("team_assignment").notNull().default(0),
  ...timestamps,
}, (table) => [
  index("lesson_instances_class_date_idx").on(table.classId, table.lessonDate),
  index("lesson_instances_slot_date_idx").on(table.classSlotId, table.lessonDate),
  index("lesson_instances_replacement_idx").on(table.classId, table.originalOccurrenceDate),
  index("lesson_instances_teacher_idx").on(table.teacherId),
  index("lesson_instances_substitute_teacher_idx").on(table.substituteTeacherId),
  check("lesson_instances_type_check", sql`${table.type} in ('REGULAR', 'REPLACEMENT', 'EXTRA')`),
  check("lesson_instances_status_check", sql`${table.status} in ('ACTIVE', 'REPLACED', 'COMPLETED', 'CANCELLED')`),
  check("lesson_instances_platform_check", sql`(${table.platformType} is null and ${table.platformOtherName} is null) or (${table.type} in ('REPLACEMENT','EXTRA') and ${table.platformType} is not null and ${table.platformType} in ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS') and ${table.platformOtherName} is null) or (${table.type} in ('REPLACEMENT','EXTRA') and ${table.platformType} is not null and ${table.platformType} = 'OTHER' and ${table.platformOtherName} is not null and length(trim(${table.platformOtherName})) > 0)`),
]);

export const zoomClassMappings = brightpath.table("zoom_class_mappings", {
  providerAccountKey: text("provider_account_key").notNull(),
  zoomMeetingId: text("zoom_meeting_id").notNull(),
  classId: text("class_id").references(() => classes.id),
  classSlotId: text("class_slot_id").references(() => classWeeklySlots.id, { onDelete: "set null" }),
  zoomHostId: text("zoom_host_id"),
  zoomTopicSnapshot: text("zoom_topic_snapshot"),
  disposition: text("disposition").notNull(),
  reconciliationState: text("reconciliation_state").notNull().default("MATCHED"),
  actedByAccountId: text("acted_by_account_id").references(() => accounts.id),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  ...timestamps,
}, (table) => [
  uniqueIndex("zoom_class_mappings_provider_identity_unique").on(table.providerAccountKey, table.zoomMeetingId),
  uniqueIndex("zoom_class_mappings_linked_legacy_class_unique").on(table.classId).where(sql`${table.disposition} = 'LINKED' and ${table.classSlotId} is null`),
  uniqueIndex("zoom_class_mappings_linked_slot_unique").on(table.classSlotId).where(sql`${table.disposition} = 'LINKED' and ${table.classSlotId} is not null`),
  index("zoom_class_mappings_class_idx").on(table.classId),
  check("zoom_class_mappings_provider_account_check", sql`${table.providerAccountKey} in ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4')`),
]);

export const zoomBookingRequests = brightpath.table("zoom_booking_requests", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id),
  // NULL only when team_assignment=1 (the whole saved Teaching Team is responsible).
  teacherId: text("teacher_id").references(() => teachers.id),
  lessonType: text("lesson_type").notNull(),
  lessonDate: date("lesson_date", { mode: "string" }).notNull(),
  startTime: time("start_time", { withTimezone: false }).notNull(),
  endTime: time("end_time", { withTimezone: false }).notNull(),
  originalOccurrenceDate: date("original_occurrence_date", { mode: "string" }),
  originalLessonId: text("original_lesson_id"),
  notes: text("notes"),
  status: text("status").notNull().default("PENDING"),
  calendarSyncEnabled: integer("calendar_sync_enabled").notNull().default(0),
  providerStatus: text("provider_status").notNull().default("DISABLED"),
  providerAccountKey: text("provider_account_key"),
  providerMeetingId: text("provider_meeting_id"),
  providerMeetingKind: text("provider_meeting_kind").notNull().default("ONE_OFF"),
  originalPlatformType: text("original_platform_type"),
  teamAssignment: integer("team_assignment").notNull().default(0),
  approvedLessonId: text("approved_lesson_id").references(() => lessonInstances.id),
  reviewedByAccountId: text("reviewed_by_account_id").references(() => accounts.id),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "string" }),
  ...timestamps,
}, (table) => [
  index("zoom_booking_requests_schedule_idx").on(table.lessonDate, table.status),
  index("zoom_booking_requests_teacher_idx").on(table.teacherId),
  uniqueIndex("zoom_booking_requests_provider_identity_unique").on(table.providerAccountKey, table.providerMeetingId).where(sql`${table.providerMeetingId} is not null and ${table.providerMeetingKind} = 'ONE_OFF'`),
  uniqueIndex("zoom_booking_requests_live_replacement_source_unique").on(table.classId, table.originalLessonId).where(sql`${table.lessonType} = 'REPLACEMENT' and ${table.status} in ('PENDING', 'BOOKED') and ${table.originalLessonId} is not null`),
  check("zoom_booking_requests_provider_meeting_kind_check", sql`${table.providerMeetingKind} in ('ONE_OFF', 'RECURRING')`),
  check("zoom_booking_requests_provider_account_check", sql`${table.providerAccountKey} is null or ${table.providerAccountKey} in ('ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2', 'ZOOM_ACCOUNT_3', 'ZOOM_ACCOUNT_4')`),
  check("zoom_booking_requests_provider_status_check", sql`${table.providerStatus} in ('DISABLED', 'CREATING', 'BOOKED', 'PROVIDER_MISSING', 'FAILED', 'CANCELLED')`),
]);

export const lessonCalendarLinks = brightpath.table("lesson_calendar_links", {
  id: text("id").primaryKey(),
  lessonInstanceId: text("lesson_instance_id").notNull().references(() => lessonInstances.id),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  provider: text("provider").notNull().default("GOOGLE"),
  googleCalendarId: text("google_calendar_id").notNull(),
  googleEventId: text("google_event_id"),
  syncStatus: text("sync_status").notNull().default("PENDING"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "string" }),
  lastErrorCode: text("last_error_code"),
  ...timestamps,
}, (table) => [
  uniqueIndex("lesson_calendar_links_recipient_unique").on(table.lessonInstanceId, table.provider, table.teacherId, table.googleCalendarId),
  index("lesson_calendar_links_teacher_idx").on(table.teacherId),
  check("lesson_calendar_links_provider_check", sql`${table.provider} in ('GOOGLE')`),
  check("lesson_calendar_links_status_check", sql`${table.syncStatus} in ('PENDING', 'SYNCED', 'FAILED')`),
]);

export const recoverySnapshots = brightpath.table("recovery_snapshots", {
  id: text("id").primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  snapshotVersion: integer("snapshot_version").notNull().default(1),
  snapshotJson: jsonb("snapshot_json").notNull(),
  deletedByAccountId: text("deleted_by_account_id").references(() => accounts.id, { onDelete: "set null" }),
  deletedByRole: text("deleted_by_role").notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  restoreStatus: text("restore_status").notNull().default("AVAILABLE"),
  restoredAt: timestamp("restored_at", { withTimezone: true, mode: "string" }),
  restoredByAccountId: text("restored_by_account_id").references(() => accounts.id, { onDelete: "set null" }),
  calendarCleanupStatus: text("calendar_cleanup_status").notNull().default("NOT_REQUIRED"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [
  index("recovery_snapshots_available_idx").on(table.restoreStatus, table.expiresAt),
  index("recovery_snapshots_entity_idx").on(table.entityType, table.entityId),
  check("recovery_snapshots_entity_type_check", sql`${table.entityType} in ('CLASS', 'STUDENT')`),
  check("recovery_snapshots_restore_status_check", sql`${table.restoreStatus} in ('AVAILABLE', 'RESTORING', 'RESTORED', 'DELETE_FAILED')`),
  check("recovery_snapshots_cleanup_status_check", sql`${table.calendarCleanupStatus} in ('PENDING', 'SUCCESS', 'PARTIAL', 'FAILED', 'NOT_REQUIRED')`),
]);

export const systemRecoveryPoints = brightpath.table("system_recovery_points", {
  id: text("id").primaryKey(), createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(), completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }), status: text("status").notNull().default("CREATING"), schemaVersion: text("schema_version").notNull(), applicationVersion: text("application_version").notNull(), sourceEnvironment: text("source_environment").notNull(), storageKey: text("storage_key").notNull(), checksumSha256: text("checksum_sha256"), manifestHashSha256: text("manifest_hash_sha256"), sizeBytes: integer("size_bytes"), recordCounts: jsonb("record_counts").notNull().default({}), retentionTier: text("retention_tier").notNull(), retainUntil: timestamp("retain_until", { withTimezone: true, mode: "string" }), validationStatus: text("validation_status").notNull().default("PENDING"), failureReason: text("failure_reason"), triggerType: text("trigger_type").notNull().default("SCHEDULED"),
}, (table) => [index("system_recovery_points_completed_idx").on(table.status, table.completedAt), check("system_recovery_points_status_check", sql`${table.status} in ('CREATING','HEALTHY','FAILED')`), check("system_recovery_points_validation_check", sql`${table.validationStatus} in ('PENDING','PASS','FAIL')`), check("system_recovery_points_retention_check", sql`${table.retentionTier} in ('HALF_HOURLY','DAILY','WEEKLY','EMERGENCY')`)]);

export const systemRecoveryJobs = brightpath.table("system_recovery_jobs", {
  id: text("id").primaryKey(), recoveryPointId: text("recovery_point_id").references(() => systemRecoveryPoints.id, { onDelete: "set null" }), startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(), completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }), status: text("status").notNull().default("RUNNING"), failureReason: text("failure_reason"),
}, (table) => [check("system_recovery_jobs_status_check", sql`${table.status} in ('RUNNING','COMPLETED','FAILED','SKIPPED')`), uniqueIndex("system_recovery_jobs_single_running_idx").on(sql`(1)`).where(sql`${table.status}='RUNNING'`)]);

export const systemRestoreJobs = brightpath.table("system_restore_jobs", {
  id: text("id").primaryKey(), recoveryPointId: text("recovery_point_id").notNull().references(() => systemRecoveryPoints.id), requestedByAccountId: text("requested_by_account_id").references(() => accounts.id, { onDelete: "set null" }), scope: jsonb("scope").notNull(), phase: text("phase").notNull().default("PREPARING"), requestedAt: timestamp("requested_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(), startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }), completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }), result: text("result"), failureReason: text("failure_reason"), safetySnapshotId: text("safety_snapshot_id").references(() => systemRecoveryPoints.id), validationSummary: jsonb("validation_summary"),
}, (table) => [check("system_restore_jobs_phase_check", sql`${table.phase} in ('PREPARING','CREATING_SAFETY_SNAPSHOT','VALIDATING_BACKUP','RESTORING','VALIDATING_RESTORE','COMPLETED','FAILED')`)]);

export const systemRecoveryAudit = brightpath.table("system_recovery_audit", {
  id: text("id").primaryKey(), action: text("action").notNull(), mainAdminAccountId: text("main_admin_account_id").references(() => accounts.id, { onDelete: "set null" }), recoveryPointId: text("recovery_point_id").references(() => systemRecoveryPoints.id, { onDelete: "set null" }), restoreScope: jsonb("restore_scope"), requestedAt: timestamp("requested_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(), startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }), completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }), result: text("result"), failureReason: text("failure_reason"), safetySnapshotId: text("safety_snapshot_id").references(() => systemRecoveryPoints.id, { onDelete: "set null" }),
});

export const attendanceSessions = brightpath.table("attendance_sessions", {
  id: text("id").primaryKey(),
  lessonInstanceId: text("lesson_instance_id").notNull().references(() => lessonInstances.id),
  classId: text("class_id").notNull().references(() => classes.id),
  teacherId: text("teacher_id").references(() => teachers.id),
  qrTokenHash: text("qr_token_hash").notNull(),
  qrAccessCode: text("qr_access_code").notNull(),
  status: text("status").notNull().default("OPEN"),
  lessonNote: text("lesson_note"),
  allMarkedAt: timestamp("all_marked_at", { withTimezone: true, mode: "string" }),
  openedAt: timestamp("opened_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true, mode: "string" }),
}, (table) => [
  uniqueIndex("attendance_sessions_lesson_unique").on(table.lessonInstanceId),
  uniqueIndex("attendance_sessions_qr_unique").on(table.qrTokenHash),
  index("attendance_sessions_class_idx").on(table.classId),
  index("attendance_sessions_teacher_idx").on(table.teacherId),
  check("attendance_sessions_status_check", sql`${table.status} in ('OPEN', 'CLOSED', 'VOID')`),
]);

export const attendanceRecords = brightpath.table("attendance_records", {
  id: text("id").primaryKey(),
  attendanceSessionId: text("attendance_session_id").notNull().references(() => attendanceSessions.id),
  studentId: text("student_id").notNull().references(() => students.id),
  classId: text("class_id").notNull().references(() => classes.id),
  studentNameSnapshot: text("student_name_snapshot").notNull(),
  status: text("status").notNull().default("PENDING"),
  method: text("method"),
  checkInTime: timestamp("check_in_time", { withTimezone: true, mode: "string" }),
  ...timestamps,
}, (table) => [
  uniqueIndex("attendance_records_session_student_unique").on(table.attendanceSessionId, table.studentId),
  index("attendance_records_student_idx").on(table.studentId),
  index("attendance_records_class_idx").on(table.classId),
  check("attendance_records_status_check", sql`${table.status} in ('PENDING', 'PRESENT', 'ABSENT', 'LEAVE', 'LATE')`),
  check("attendance_records_method_check", sql`${table.method} is null or ${table.method} in ('QR', 'MANUAL_CORRECTION', 'FINALIZED')`),
]);

export const auditLogs = brightpath.table("audit_logs", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => accounts.id),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  metadata: text("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [index("audit_logs_account_idx").on(table.accountId)]);

export const lessonCalendarPolicyTransitions = brightpath.table("lesson_calendar_policy_transitions", {
  lessonInstanceId: text("lesson_instance_id").primaryKey().references(() => lessonInstances.id),
  policyVersion: integer("policy_version").notNull(),
  reconciledAt: timestamp("reconciled_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// Student deletion receipt, separate from Teacher deletion semantics.
export const studentRemovalOperations = brightpath.table("student_removal_operations", {
  id: text("id").primaryKey().notNull(),
  requestedByAccountId: text("requested_by_account_id"),
  studentIds: text("student_ids").notNull(),
  studentCount: integer("student_count").notNull(),
  validatedCount: integer("validated_count").notNull(),
  completed: integer("completed").notNull().default(0),
  affectedClassIds: text("affected_class_ids").notNull().default("[]"),
  stageStartedMs: bigint("stage_started_ms", { mode: "number" }),
  snapshotMs: bigint("snapshot_ms", { mode: "number" }).notNull().default(0),
  databaseMs: bigint("database_ms", { mode: "number" }).notNull().default(0),
  expiresAt: text("expires_at").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (row) => [
  check("student_removal_complete_check", sql`${row.validatedCount} = ${row.studentCount}`),
  check("student_removal_count_check", sql`${row.studentCount} BETWEEN 1 AND 200`),
  check("student_removal_status_check", sql`${row.completed} IN (0,1)`),
]);

// Issuance and QR countdown only; attendance remains in attendanceSessions/attendanceRecords.
export const lessonQrCredentials = brightpath.table("lesson_qr_credentials", {
  lessonInstanceId: text("lesson_instance_id").primaryKey().references(() => lessonInstances.id, {onDelete:"cascade"}),
  tokenHash: text("token_hash").notNull().unique(),
  accessCode: text("access_code").notNull(),
  revision: integer("revision").notNull(),
  revoked: integer("revoked").notNull().default(0),
  manualActivatedAt: timestamp("manual_activated_at", {withTimezone:true, mode:"string"}),
  manualCutoffAt: timestamp("manual_cutoff_at", {withTimezone:true, mode:"string"}),
  firstCheckInAt: timestamp("first_check_in_at", {withTimezone:true, mode:"string"}),
  durationMinutes: integer("duration_minutes"),
  qrExpiresAt: timestamp("qr_expires_at", {withTimezone:true, mode:"string"}),
  lockVersion: integer("lock_version").notNull().default(0),
}, (table) => [check("lesson_qr_credentials_lock_version_check", sql`${table.lockVersion} >= 0`)]);

export const accountActivity = brightpath.table('account_activity', {
  accountId: text('account_id').primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  lastAccessAt: timestamp('last_access_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const accountPreferences = brightpath.table("account_preferences", {
  accountId: text("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  theme: text("theme").notNull().default("light"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (table) => [check("account_preferences_theme_check", sql`${table.theme} in ('light', 'dark')`)]);

// Shared by pending-request and confirmed-approval email events.
export const zoomNotificationDeliveries = brightpath.table("zoom_notification_deliveries", {
 deliveryKey: text("delivery_key").primaryKey(),
 eventType: text("event_type").notNull(),
 requestId: text("request_id").notNull(),
 accountId: text("account_id").notNull(),
 recipient: text("recipient").notNull(),
 messagePayload: text("message_payload").notNull(),
 status: text("status").notNull(),
 attempts: integer("attempts").notNull().default(1),
 providerId: text("provider_id"),
 createdAt: text("created_at").notNull(),
 updatedAt: text("updated_at").notNull(),
});

// Zoom account login details shared with chosen Teachers. Only AES-GCM
// ciphertext is stored; the key is the ZOOM_CREDENTIAL_ENCRYPTION_KEY secret.
export const zoomAccountLogins = brightpath.table("zoom_account_logins", {
  providerAccountKey: text("provider_account_key").primaryKey(),
  loginEmail: text("login_email").notNull(),
  passwordCiphertext: text("password_ciphertext").notNull(),
  passwordIv: text("password_iv").notNull(),
  updatedByAccountId: text("updated_by_account_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [check("zoom_account_logins_provider_account_key_check", sql`${table.providerAccountKey} in ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')`)]);

export const zoomAccountLoginViewers = brightpath.table("zoom_account_login_viewers", {
  providerAccountKey: text("provider_account_key").notNull(),
  teacherId: text("teacher_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.providerAccountKey, table.teacherId] }),
  index("zoom_account_login_viewers_teacher_idx").on(table.teacherId),
  check("zoom_account_login_viewers_provider_account_key_check", sql`${table.providerAccountKey} in ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4')`),
]);

// A finalized Attendance that Main Admin removed. The whole session and its
// records are kept here, so the lesson can be recorded again or restored.
export const removedAttendance = brightpath.table("removed_attendance", {
 sessionId: text("session_id").primaryKey(),
 lessonInstanceId: text("lesson_instance_id").notNull(),
 classId: text("class_id").notNull(),
 status: text("status").notNull(),
 presentCount: integer("present_count").notNull().default(0),
 absentCount: integer("absent_count").notNull().default(0),
 snapshotJson: text("snapshot_json").notNull(),
 removedBy: text("removed_by"),
 removedAt: text("removed_at").notNull(),
 restoredBy: text("restored_by"),
 restoredAt: text("restored_at"),
}, (table) => [
 index("removed_attendance_status_idx").on(table.status, table.removedAt),
 index("removed_attendance_lesson_idx").on(table.lessonInstanceId, table.status),
]);

// One row per finalized lesson: the Zoom cloud recording found for it, or a
// recording link a teacher pasted for Google Meet, Teams or Other lessons.
export const lessonRecordings = brightpath.table("lesson_recordings", {
 lessonInstanceId: text("lesson_instance_id").primaryKey(),
 attendanceSessionId: text("attendance_session_id").notNull(),
 status: text("status").notNull(),
 providerAccountKey: text("provider_account_key"),
 zoomMeetingId: text("zoom_meeting_id"),
 windowStart: text("window_start"),
 windowEnd: text("window_end"),
 linksJson: text("links_json").notNull().default("[]"),
 candidatesJson: text("candidates_json").notNull().default("[]"),
 attempts: integer("attempts").notNull().default(0),
 nextCheckAt: text("next_check_at"),
 lastCheckedAt: text("last_checked_at"),
 lastError: text("last_error"),
 updatedBy: text("updated_by"),
 createdAt: text("created_at").notNull(),
 updatedAt: text("updated_at").notNull(),
}, (table) => [
 index("lesson_recordings_due_idx").on(table.status, table.nextCheckAt),
 index("lesson_recordings_meeting_idx").on(table.providerAccountKey, table.zoomMeetingId),
]);
