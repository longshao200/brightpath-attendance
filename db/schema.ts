import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
};

export const teachers = sqliteTable("teachers", {
  id: text("id").primaryKey(),
  qrExpiryMinutes: integer("qr_expiry_minutes").notNull().default(0),
  englishName: text("english_name").notNull(),
  chineseName: text("chinese_name"),
  email: text("email").notNull(),
  phone: text("phone"),
  status: text("status", { enum: ["PENDING", "ACTIVE", "DISABLED"] }).notNull().default("PENDING"),
  lastLoginAt: text("last_login_at"),
  ...timestamps,
}, (table) => [uniqueIndex("teachers_email_unique").on(table.email), check("teachers_qr_policy_check", sql`${table.qrExpiryMinutes} in (0,5,10,15,20,30)`)]);

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  username: text("username").notNull(),
  usernameNormalized: text("username_normalized").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  role: text("role", { enum: ["MAIN_ADMIN", "TEACHER"] }).notNull(),
  status: text("status", { enum: ["ACTIVE", "DISABLED"] }).notNull().default("ACTIVE"),
  teacherId: text("teacher_id").references(() => teachers.id),
  sessionVersion: integer("session_version").notNull().default(1),
  ...timestamps,
}, (table) => [
  uniqueIndex("accounts_username_unique").on(table.usernameNormalized),
  uniqueIndex("accounts_teacher_unique").on(table.teacherId),
]);

export const authSessions = sqliteTable("auth_sessions", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  tokenHash: text("token_hash").notNull(),
  sessionVersion: integer("session_version").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("auth_sessions_token_unique").on(table.tokenHash),
  index("auth_sessions_account_idx").on(table.accountId),
]);

// Deliberately no Teacher FK: a completed removal keeps only its opaque identity receipt.
export const teacherPermanentRemovals = sqliteTable("teacher_permanent_removals", {
  teacherId: text("teacher_id").primaryKey(),
  operationId: text("operation_id").notNull(),
  confirmedStatus: text("confirmed_status").notNull(),
  removedAt: text("removed_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [check("teacher_permanent_removals_status_check", sql`${table.confirmedStatus} = 'DISABLED'`)]);

export const teacherAccessEmailAttempts = sqliteTable("teacher_access_email_attempts", {
  teacherId: text("teacher_id").primaryKey().references(() => teachers.id, { onDelete: "cascade" }),
  attemptId: text("attempt_id").notNull(),
  lastAttemptAt: text("last_attempt_at").notNull(),
  status: text("status").notNull(),
  emailType: text("email_type").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  providerMessageId: text("provider_message_id"),
  providerStatus: integer("provider_status"),
  errorCode: text("error_code"),
});

export const activationTokens = sqliteTable("activation_tokens", {
  id: text("id").primaryKey(),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("activation_tokens_token_unique").on(table.tokenHash)]);

export const googleCalendarOauthStates = sqliteTable("google_calendar_oauth_states", {
  id: text("id").primaryKey(),
  stateHash: text("state_hash").notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  sessionTokenHash: text("session_token_hash").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [uniqueIndex("google_calendar_oauth_states_hash_unique").on(table.stateHash)]);

export const teacherCalendarConnections = sqliteTable("teacher_calendar_connections", {
  id: text("id").primaryKey(),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  provider: text("provider").notNull().default("GOOGLE"),
  googleAccountEmail: text("google_account_email"),
  calendarId: text("calendar_id").notNull().default("primary"),
  calendarName: text("calendar_name"),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  tokenExpiresAt: text("token_expires_at"),
  calendarSyncDefaultEnabled: integer("calendar_sync_default_enabled", { mode: "boolean" }).notNull().default(true),
  ...timestamps,
}, (table) => [uniqueIndex("teacher_calendar_connections_teacher_unique").on(table.teacherId)]);

export const students = sqliteTable("students", {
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
  status: text("status", { enum: ["ACTIVE", "ARCHIVED"] }).notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  index("students_name_idx").on(table.normalizedEnglishName),
  index("students_creator_idx").on(table.createdByAccountId),
]);

export const classes = sqliteTable("classes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  teacherId: text("teacher_id").references(() => teachers.id),
  previousTeacherId: text("previous_teacher_id").references(() => teachers.id),
  weeklyDay: integer("weekly_day").notNull(),
  startDate: text("start_date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  location: text("location"),
  platformType: text("platform_type", { enum: ["ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"] }).notNull().default("OTHER"),
  platformOtherName: text("platform_other_name"),
  calendarSyncEnabled: integer("calendar_sync_enabled", { mode: "boolean" }).notNull().default(true),
  notes: text("notes"),
  status: text("status", { enum: ["ACTIVE", "REMOVED", "ARCHIVED"] }).notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  index("classes_teacher_idx").on(table.teacherId),
  index("classes_previous_teacher_idx").on(table.previousTeacherId),
]);

export const classTeachers = sqliteTable("class_teachers", {
  displayOrder: integer("display_order"),
  classId: text("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  teacherId: text("teacher_id").notNull().references(() => teachers.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("class_teachers_class_teacher_unique").on(table.classId, table.teacherId),
  index("class_teachers_teacher_idx").on(table.teacherId),
]);

export const classWeeklySlots = sqliteTable("class_weekly_slots", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id, { onDelete: "cascade" }),
  weekday: integer("weekday").notNull(),
  startDate: text("start_date"),
  endDate: text("end_date"),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  assignmentMode: text("assignment_mode", { enum: ["LEGACY", "FIXED", "TEAM"] }).notNull().default("LEGACY"),
  platformType: text("platform_type", { enum: ["ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"] }).notNull().default("OTHER"),
  platformOtherName: text("platform_other_name"),
  // Google Meet code (abc-defg-hij) for a GOOGLE_MEET slot; null when none is saved.
  meetCode: text("meet_code"),
  status: text("status", { enum: ["ACTIVE", "DISABLED"] }).notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [index("class_weekly_slots_class_status_idx").on(table.classId, table.status)]);

export const classSlotTeachers = sqliteTable("class_slot_teachers", {
  slotId: text("slot_id").notNull().references(() => classWeeklySlots.id, { onDelete: "cascade" }),
  teacherId: text("teacher_id").notNull().references(() => teachers.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [
  uniqueIndex("class_slot_teachers_slot_teacher_unique").on(table.slotId, table.teacherId),
  index("class_slot_teachers_teacher_idx").on(table.teacherId),
]);

export const classSlotProviderMappings = sqliteTable("class_slot_provider_mappings", {
  id: text("id").primaryKey(),
  slotId: text("slot_id").notNull().references(() => classWeeklySlots.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  providerAccountKey: text("provider_account_key"),
  externalResourceId: text("external_resource_id").notNull(),
  status: text("status", { enum: ["ACTIVE", "DISABLED"] }).notNull().default("ACTIVE"),
  ...timestamps,
}, (table) => [
  uniqueIndex("class_slot_provider_slot_provider_unique").on(table.slotId, table.provider),
  uniqueIndex("class_slot_provider_external_unique").on(table.provider, table.providerAccountKey, table.externalResourceId),
]);

export const enrolments = sqliteTable("enrolments", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id),
  studentId: text("student_id").notNull().references(() => students.id),
  status: text("status", { enum: ["ACTIVE", "INACTIVE"] }).notNull().default("ACTIVE"),
  enrolledAt: text("enrolled_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  endedAt: text("ended_at"),
}, (table) => [
  uniqueIndex("enrolments_class_student_unique").on(table.classId, table.studentId),
  index("enrolments_student_idx").on(table.studentId),
]);

export const lessonInstances = sqliteTable("lesson_instances", {
  id: text("id").primaryKey(),
  qrRevision: integer("qr_revision").notNull().default(0),
  classId: text("class_id").notNull().references(() => classes.id),
  classSlotId: text("class_slot_id").references(() => classWeeklySlots.id, { onDelete: "set null" }),
  teacherId: text("teacher_id").references(() => teachers.id),
  substituteTeacherId: text("substitute_teacher_id").references(() => teachers.id),
  substituteReason: text("substitute_reason"),
  type: text("type", { enum: ["REGULAR", "REPLACEMENT", "EXTRA"] }).notNull(),
  status: text("status", { enum: ["ACTIVE", "REPLACED", "COMPLETED", "CANCELLED"] }).notNull().default("ACTIVE"),
  lessonDate: text("lesson_date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  originalOccurrenceDate: text("original_occurrence_date"),
  replacesLessonId: text("replaces_lesson_id"),
  reason: text("reason"),
  calendarSyncEnabled: integer("calendar_sync_enabled", { mode: "boolean" }).notNull().default(true),
  // NULL inherits the Weekly Slot / Class Platform; only one-off Replacement / Extra lessons store an override.
  platformType: text("platform_type", { enum: ["ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"] }),
  platformOtherName: text("platform_other_name"),
  // 1 = whole saved Teaching Team is responsible for this one-off Extra / Replacement (teacher_id stays NULL).
  teamAssignment: integer("team_assignment").notNull().default(0),
  ...timestamps,
}, (table) => [
  index("lesson_instances_class_date_idx").on(table.classId, table.lessonDate),
  index("lesson_instances_replaces_lesson_idx").on(table.replacesLessonId),
  index("lesson_instances_slot_date_idx").on(table.classSlotId, table.lessonDate),
]);

export const zoomClassMappings = sqliteTable("zoom_class_mappings", {
  providerAccountKey: text("provider_account_key", { enum: ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2", "ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"] }).notNull(),
  zoomMeetingId: text("zoom_meeting_id").notNull(),
  classId: text("class_id").references(() => classes.id),
  classSlotId: text("class_slot_id").references(() => classWeeklySlots.id, { onDelete: "set null" }),
  zoomHostId: text("zoom_host_id"),
  zoomTopicSnapshot: text("zoom_topic_snapshot"),
  disposition: text("disposition", { enum: ["LINKED", "IGNORED"] }).notNull(),
  reconciliationState: text("reconciliation_state", { enum: ["MATCHED", "SCHEDULE_MISMATCH", "UNSUPPORTED_RECURRENCE", "PROVIDER_MISSING"] }).notNull().default("MATCHED"),
  actedByAccountId: text("acted_by_account_id").references(() => accounts.id),
  lastSeenAt: text("last_seen_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  ...timestamps,
}, (table) => [
  uniqueIndex("zoom_class_mappings_provider_identity_unique").on(table.providerAccountKey, table.zoomMeetingId),
  uniqueIndex("zoom_class_mappings_linked_legacy_class_unique").on(table.classId).where(sql`${table.disposition} = 'LINKED' and ${table.classSlotId} is null`),
  uniqueIndex("zoom_class_mappings_linked_slot_unique").on(table.classSlotId).where(sql`${table.disposition} = 'LINKED' and ${table.classSlotId} is not null`),
  index("zoom_class_mappings_class_idx").on(table.classId),
]);

export const zoomBookingRequests = sqliteTable("zoom_booking_requests", {
  id: text("id").primaryKey(),
  classId: text("class_id").notNull().references(() => classes.id),
  // NULL only when team_assignment=1 (the whole saved Teaching Team is responsible).
  teacherId: text("teacher_id").references(() => teachers.id),
  lessonType: text("lesson_type", { enum: ["REPLACEMENT", "EXTRA"] }).notNull(),
  lessonDate: text("lesson_date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  originalPlatformType: text("original_platform_type", { enum: ["ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"] }),
  teamAssignment: integer("team_assignment").notNull().default(0),
  originalOccurrenceDate: text("original_occurrence_date"),
  originalLessonId: text("original_lesson_id"),
  notes: text("notes"),
  status: text("status", { enum: ["PENDING", "BOOKED", "REJECTED", "CANCELLED"] }).notNull().default("PENDING"),
  calendarSyncEnabled: integer("calendar_sync_enabled").notNull().default(0),
  providerStatus: text("provider_status", { enum: ["DISABLED", "CREATING", "BOOKED", "PROVIDER_MISSING", "FAILED", "CANCELLED"] }).notNull().default("DISABLED"),
  providerAccountKey: text("provider_account_key", { enum: ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2", "ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"] }),
  providerMeetingId: text("provider_meeting_id"),
  providerMeetingKind: text("provider_meeting_kind", { enum: ["ONE_OFF", "RECURRING"] }).notNull().default("ONE_OFF"),
  approvedLessonId: text("approved_lesson_id").references(() => lessonInstances.id),
  reviewedByAccountId: text("reviewed_by_account_id").references(() => accounts.id),
  reviewedAt: text("reviewed_at"),
  ...timestamps,
}, (table) => [
  index("zoom_booking_requests_schedule_idx").on(table.lessonDate, table.status),
  index("zoom_booking_requests_teacher_idx").on(table.teacherId),
  uniqueIndex("zoom_booking_requests_provider_identity_unique").on(table.providerAccountKey, table.providerMeetingId).where(sql`${table.providerMeetingId} is not null and ${table.providerMeetingKind} = 'ONE_OFF'`),
  uniqueIndex("zoom_booking_requests_live_replacement_source_unique").on(table.classId, table.originalLessonId).where(sql`${table.lessonType} = 'REPLACEMENT' and ${table.status} in ('PENDING', 'BOOKED') and ${table.originalLessonId} is not null`),
  check("zoom_booking_requests_provider_meeting_kind_check", sql`${table.providerMeetingKind} in ('ONE_OFF', 'RECURRING')`),
]);

export const lessonCalendarLinks = sqliteTable("lesson_calendar_links", {
  id: text("id").primaryKey(),
  lessonInstanceId: text("lesson_instance_id").notNull().references(() => lessonInstances.id),
  teacherId: text("teacher_id").notNull().references(() => teachers.id),
  provider: text("provider", { enum: ["GOOGLE"] }).notNull().default("GOOGLE"),
  googleCalendarId: text("google_calendar_id").notNull(),
  googleEventId: text("google_event_id"),
  syncStatus: text("sync_status", { enum: ["PENDING", "SYNCED", "FAILED"] }).notNull().default("PENDING"),
  lastSyncedAt: text("last_synced_at"),
  lastErrorCode: text("last_error_code"),
  ...timestamps,
}, (table) => [
  uniqueIndex("lesson_calendar_links_recipient_unique").on(table.lessonInstanceId, table.provider, table.teacherId, table.googleCalendarId),
  index("lesson_calendar_links_teacher_idx").on(table.teacherId),
]);

export const recoverySnapshots = sqliteTable("recovery_snapshots", {
  id: text("id").primaryKey(),
  entityType: text("entity_type", { enum: ["CLASS", "STUDENT"] }).notNull(),
  entityId: text("entity_id").notNull(),
  snapshotVersion: integer("snapshot_version").notNull().default(1),
  snapshotJson: text("snapshot_json").notNull(),
  deletedByAccountId: text("deleted_by_account_id").references(() => accounts.id, { onDelete: "set null" }),
  deletedByRole: text("deleted_by_role").notNull(),
  deletedAt: text("deleted_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  expiresAt: text("expires_at").notNull(),
  restoreStatus: text("restore_status", { enum: ["AVAILABLE", "RESTORING", "RESTORED", "DELETE_FAILED"] }).notNull().default("AVAILABLE"),
  restoredAt: text("restored_at"),
  restoredByAccountId: text("restored_by_account_id").references(() => accounts.id, { onDelete: "set null" }),
  calendarCleanupStatus: text("calendar_cleanup_status", { enum: ["PENDING", "SUCCESS", "PARTIAL", "FAILED", "NOT_REQUIRED"] }).notNull().default("NOT_REQUIRED"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [index("recovery_snapshots_available_idx").on(table.restoreStatus, table.expiresAt), index("recovery_snapshots_entity_idx").on(table.entityType, table.entityId)]);

export const attendanceSessions = sqliteTable("attendance_sessions", {
  id: text("id").primaryKey(),
  lessonInstanceId: text("lesson_instance_id").notNull().references(() => lessonInstances.id),
  classId: text("class_id").notNull().references(() => classes.id),
  teacherId: text("teacher_id").references(() => teachers.id),
  qrTokenHash: text("qr_token_hash").notNull(),
  qrAccessCode: text("qr_access_code").notNull(),
  status: text("status", { enum: ["OPEN", "CLOSED", "VOID"] }).notNull().default("OPEN"),
  lessonNote: text("lesson_note"),
  allMarkedAt: text("all_marked_at"),
  openedAt: text("opened_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  expiresAt: text("expires_at").notNull(),
  closedAt: text("closed_at"),
}, (table) => [
  uniqueIndex("attendance_sessions_lesson_unique").on(table.lessonInstanceId),
  uniqueIndex("attendance_sessions_qr_unique").on(table.qrTokenHash),
]);

export const attendanceRecords = sqliteTable("attendance_records", {
  id: text("id").primaryKey(),
  attendanceSessionId: text("attendance_session_id").notNull().references(() => attendanceSessions.id),
  studentId: text("student_id").notNull().references(() => students.id),
  classId: text("class_id").notNull().references(() => classes.id),
  studentNameSnapshot: text("student_name_snapshot").notNull(),
  status: text("status", { enum: ["PENDING", "PRESENT", "ABSENT", "LEAVE", "LATE"] }).notNull().default("PENDING"),
  method: text("method", { enum: ["QR", "MANUAL_CORRECTION", "FINALIZED"] }),
  checkInTime: text("check_in_time"),
  ...timestamps,
}, (table) => [
  uniqueIndex("attendance_records_session_student_unique").on(table.attendanceSessionId, table.studentId),
  index("attendance_records_student_idx").on(table.studentId),
]);

export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => accounts.id),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  metadata: text("metadata"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const lessonCalendarPolicyTransitions = sqliteTable("lesson_calendar_policy_transitions", {
  lessonInstanceId: text("lesson_instance_id").primaryKey().references(() => lessonInstances.id),
  policyVersion: integer("policy_version").notNull(),
  reconciledAt: text("reconciled_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// Student deletion receipt, separate from Teacher deletion semantics.
export const studentRemovalOperations = sqliteTable("student_removal_operations", {
  id: text("id").primaryKey().notNull(),
  requestedByAccountId: text("requested_by_account_id"),
  studentIds: text("student_ids").notNull(),
  studentCount: integer("student_count").notNull(),
  validatedCount: integer("validated_count").notNull(),
  completed: integer("completed").notNull().default(0),
  affectedClassIds: text("affected_class_ids").notNull().default("[]"),
  stageStartedMs: integer("stage_started_ms"),
  snapshotMs: integer("snapshot_ms").notNull().default(0),
  databaseMs: integer("database_ms").notNull().default(0),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (row) => [
  check("student_removal_complete_check", sql`${row.validatedCount} = ${row.studentCount}`),
  check("student_removal_count_check", sql`${row.studentCount} BETWEEN 1 AND 200`),
  check("student_removal_status_check", sql`${row.completed} IN (0,1)`),
]);

// Issuance and QR countdown only; attendance remains in attendanceSessions/attendanceRecords.
export const lessonQrCredentials = sqliteTable("lesson_qr_credentials", {
  activeLessonInstanceId: text("active_lesson_instance_id").references(() => lessonInstances.id),
  lessonInstanceId: text("lesson_instance_id").primaryKey().references(() => lessonInstances.id, {onDelete:"cascade"}),
  tokenHash: text("token_hash").notNull().unique(),
  accessCode: text("access_code").notNull(),
  revision: integer("revision").notNull(),
  revoked: integer("revoked").notNull().default(0),
  manualActivatedAt: text("manual_activated_at"),
  manualCutoffAt: text("manual_cutoff_at"),
  firstCheckInAt: text("first_check_in_at"),
  durationMinutes: integer("duration_minutes"),
  qrExpiresAt: text("qr_expires_at"),
  lockVersion: integer("lock_version").notNull().default(0),
}, (table) => [
  check("lesson_qr_credentials_lock_version_check", sql`${table.lockVersion} >= 0`),
  uniqueIndex("lesson_qr_effective_lesson_unique").on(sql`COALESCE(${table.activeLessonInstanceId},${table.lessonInstanceId})`),
]);

export const accountActivity = sqliteTable('account_activity', {
  accountId: text('account_id').primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  lastAccessAt: text('last_access_at').notNull(),
});

export const accountPreferences = sqliteTable("account_preferences", {
  accountId: text("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  theme: text("theme").notNull().default("light"),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => [check("account_preferences_theme_check", sql`${table.theme} in ('light', 'dark')`)]);

// Shared by pending-request and confirmed-approval email events.
export const zoomNotificationDeliveries = sqliteTable("zoom_notification_deliveries", {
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
export const zoomAccountLogins = sqliteTable("zoom_account_logins", {
  providerAccountKey: text("provider_account_key", { enum: ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"] }).primaryKey(),
  loginEmail: text("login_email").notNull(),
  passwordCiphertext: text("password_ciphertext").notNull(),
  passwordIv: text("password_iv").notNull(),
  updatedByAccountId: text("updated_by_account_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const zoomAccountLoginViewers = sqliteTable("zoom_account_login_viewers", {
  providerAccountKey: text("provider_account_key", { enum: ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"] }).notNull(),
  teacherId: text("teacher_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.providerAccountKey, table.teacherId] }),
  index("zoom_account_login_viewers_teacher_idx").on(table.teacherId),
]);

// A finalized Attendance that Main Admin removed. The whole session and its
// records are kept here, so the lesson can be recorded again or restored.
export const removedAttendance = sqliteTable("removed_attendance", {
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
export const lessonRecordings = sqliteTable("lesson_recordings", {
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
