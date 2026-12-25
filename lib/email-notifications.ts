import type { ApplicationDatabase } from "@/lib/database";
import { malaysiaLessonWindow } from "@/lib/lesson-time";
import { testEmailConfiguration } from '@/lib/test-provider-network';

export const REMINDER_TYPES = ["CLASS_30_MIN", "CLASS_5_MIN", "CLASS_END_5_MIN"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

export type EmailConfiguration = { apiKey: string; from: string; baseUrl: URL; testTransport?: (url: string, init: RequestInit) => Promise<Response> };

// Real Resend delivery is permitted only for explicitly named live runtimes.
// Production is a distinct deployment from Staging; an unset or unknown
// ENVIRONMENT still fails closed. Test keeps its own sandboxed transport.
export const LIVE_EMAIL_ENVIRONMENTS = ["staging", "production"] as const;

export type EmailConfigurationIssue = "ENVIRONMENT_NOT_ENABLED" | "SETTINGS_MISSING" | "BASE_URL_INVALID";

/** Non-secret reason code for Admin-only diagnostics; never exposes values. */
export function emailConfigurationIssue(runtime: Record<string, unknown>): EmailConfigurationIssue | null {
  try { stagingEmailConfiguration(runtime); return null; }
  catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/only enabled/.test(message)) return "ENVIRONMENT_NOT_ENABLED";
    if (/APP_BASE_URL|Invalid URL/i.test(message)) return "BASE_URL_INVALID";
    return "SETTINGS_MISSING";
  }
}

// Name kept for existing call sites; it now covers every live runtime.
export function stagingEmailConfiguration(runtime: Record<string, unknown>): EmailConfiguration {
  if (runtime.ENVIRONMENT === 'test') return testEmailConfiguration(runtime);
  if (!(LIVE_EMAIL_ENVIRONMENTS as readonly unknown[]).includes(runtime.ENVIRONMENT)) throw new Error("BrightPath notifications are only enabled in staging and production.");
  const apiKey = String(runtime.RESEND_API_KEY ?? "");
  const from = String(runtime.NOTIFICATION_FROM_EMAIL ?? runtime.PASSWORD_RESET_FROM_EMAIL ?? "");
  const rawBaseUrl = String(runtime.APP_BASE_URL ?? "");
  if (!apiKey || !from || !rawBaseUrl) throw new Error("Email notifications are not configured.");
  const baseUrl = new URL(rawBaseUrl);
  if (baseUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS.");
  return { apiKey, from, baseUrl };
}

// A definite provider rejection can be retried; transport/5xx failures may have
// delivered already and must never be treated as a definite failure by digests.
export class EmailDeliveryRejectedError extends Error {
  constructor(public readonly status: number) { super(`Resend rejected the email (${status}).`); }
}

export async function deliverEmail(configuration: EmailConfiguration, message: { to: string; subject: string; text: string; html: string }, options: { idempotencyKey?: string; signal?: AbortSignal } = {}) {
  const response = await (configuration.testTransport ?? fetch)("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${configuration.apiKey}`, "content-type": "application/json", ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}) },
    ...(options.signal ? { signal: options.signal } : {}),
    body: JSON.stringify({ from: configuration.from, ...message, to: [message.to] }),
  });
  if (!response.ok) throw new EmailDeliveryRejectedError(response.status);
  return response.json().catch(() => ({})) as Promise<{ id?: string }>;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const shell = (title: string, body: string, button?: { label: string; url: string }) => `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:560px;margin:32px auto;background:white;border:1px solid #e2e8f0;border-radius:16px;padding:32px"><div style="color:#0369a1;font-size:14px;font-weight:700">BRIGHTPATH ATTENDANCE</div><h1 style="font-size:24px">${escapeHtml(title)}</h1>${body}${button ? `<p style="margin-top:24px"><a href="${escapeHtml(button.url)}" style="background:#0284c7;color:white;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700">${escapeHtml(button.label)}</a></p><p style="font-size:12px;color:#64748b;overflow-wrap:anywhere">${escapeHtml(button.url)}</p>` : ""}</div></body></html>`;

export async function sendTeacherActivationEmail(configuration: EmailConfiguration, teacher: { name: string; email: string }, activationUrl: string) {
  return deliverEmail(configuration, {
    to: teacher.email,
    subject: "Activate your BrightPath Teacher account",
    text: `Hello ${teacher.name},\n\nActivate your BrightPath Teacher account: ${activationUrl}\n\nThis one-time link expires in 24 hours. No password is included in this email.`,
    html: shell(`Welcome, ${teacher.name}`, `<p>Your BrightPath Teacher account is ready. Set your username and password using the button below.</p><p>This link is one-time and expires in 24 hours.</p>`, { label: "Activate Account", url: activationUrl }),
  });
}

type Occurrence = { occurrence_key: string; class_name: string; lesson_date: string; start_time: string; end_time: string; lesson_type: string; teacher_name: string; teacher_email: string };
// Keep CLASS_END_5_MIN as the durable database identifier for compatibility;
// its user-facing schedule is now ten minutes before the lesson ends.
const reminderOffset = (type: ReminderType) => type === "CLASS_30_MIN" ? -30 : type === "CLASS_5_MIN" ? -5 : -10;
const targetTime = (row: Occurrence, type: ReminderType) => {
  const window = malaysiaLessonWindow(row.lesson_date, row.start_time, row.end_time);
  return new Date((type === "CLASS_END_5_MIN" ? window.end : window.start).getTime() + reminderOffset(type) * 60_000);
};

export function reminderMessage(row: Occurrence, type: ReminderType, baseUrl = new URL("https://brightpath.invalid")) {
  const typeLabel = row.lesson_type === "REGULAR" ? "" : ` · ${row.lesson_type}`;
  const details = `${row.lesson_date} · ${row.start_time.slice(0, 5)}–${row.end_time.slice(0, 5)}${typeLabel}`;
  const url = new URL("/", baseUrl);
  if (type === "CLASS_30_MIN") return { subject: "BrightPath — Class starts in 30 minutes", text: `${row.class_name}\n${details}\n\nYour class starts in 30 minutes.\n\nPrepare your attendance session.`, html: shell("Class starts in 30 minutes", `<p><strong>${escapeHtml(row.class_name)}</strong><br>${escapeHtml(details)}</p><p>Your class starts in 30 minutes.</p><p>Prepare your attendance session.</p>`, { label: "Open BrightPath", url: url.href }) };
  if (type === "CLASS_5_MIN") return { subject: "BrightPath — Class starts in 5 minutes", text: `${row.class_name}\n${details}\n\nOpen QR Attendance when you are ready.`, html: shell("Class starts in 5 minutes", `<p><strong>${escapeHtml(row.class_name)}</strong><br>${escapeHtml(details)}</p><p>Open QR Attendance when you are ready.</p>`, { label: "Open BrightPath", url: url.href }) };
  return { subject: "BrightPath — Class ends in 10 minutes", text: `${row.class_name}\n\nBefore finishing:\n\nReview attendance\nAdd a Lesson Note (optional)\nClose Attendance`, html: shell("Class ends in 10 minutes", `<p><strong>${escapeHtml(row.class_name)}</strong></p><p>Before finishing:</p><ul><li>Review attendance</li><li>Add a Lesson Note (optional)</li><li>Close Attendance</li></ul>`, { label: "Open Live Attendance", url: url.href }) };
}

type ReminderRecipient = Occurrence & { teacher_id: string; recipient_teacher_id: string; team_slot: boolean };

/**
 * Ledger key for one recipient of one occurrence. The Class Teacher keeps the
 * original per-occurrence key (FIXED/LEGACY rows are unchanged and in-flight
 * reminders are not re-sent after deploy); other Teaching Team members of a
 * TEAM occurrence each get their own key under the existing unique constraint.
 */
export const reminderDeliveryKey = (row: Pick<ReminderRecipient, "occurrence_key" | "teacher_id" | "recipient_teacher_id" | "team_slot">) =>
  row.team_slot && row.recipient_teacher_id !== row.teacher_id ? `${row.occurrence_key}:teacher:${row.recipient_teacher_id}` : row.occurrence_key;

export async function processDueReminders(db: ApplicationDatabase, configuration: EmailConfiguration, now = new Date()) {
  // PostgreSQL-only query: this module is invoked solely by the staging Hyperdrive scheduled handler.
  // A Regular occurrence of a Weekly Slot assigned to Teaching Team (TEAM) goes to every
  // active saved Teaching Team member; every other occurrence keeps c.teacher_id as before.
  // Substitute routing is intentionally unchanged.
  // A Class with no ACTIVE enrolled Student gets no Class Reminder (owner decision 2026-12-25).
  const result = await db.prepare(`WITH dates AS (SELECT generate_series((?::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1, (?::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 1, interval '1 day')::date AS lesson_date),
  explicit AS (SELECT 'instance:' || li.id AS occurrence_key, c.name AS class_name, li.lesson_date::text, li.start_time::text, li.end_time::text, li.type AS lesson_type, c.teacher_id, c.id AS class_id,
    ((li.type='REGULAR' AND EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.id=li.class_slot_id AND ws.class_id=c.id AND ws.assignment_mode='TEAM')) OR (li.type<>'REGULAR' AND li.team_assignment=1)) AS team_slot
    FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE c.status='ACTIVE' AND li.status NOT IN ('CANCELLED','REPLACED')),
  regular AS (SELECT 'regular:' || c.id || ':' || d.lesson_date::text AS occurrence_key, c.name AS class_name, d.lesson_date::text, c.start_time::text, c.end_time::text, 'REGULAR' AS lesson_type, c.teacher_id, c.id AS class_id,
    EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE' AND ws.assignment_mode='TEAM' AND ws.weekday=extract(dow from d.lesson_date) AND ws.start_time=c.start_time AND ws.end_time=c.end_time AND COALESCE(ws.start_date,c.start_date)<=d.lesson_date AND (ws.end_date IS NULL OR ws.end_date>=d.lesson_date)) AS team_slot
    FROM classes c CROSS JOIN dates d WHERE c.status='ACTIVE' AND d.lesson_date>=c.start_date AND extract(dow from d.lesson_date)=c.weekly_day AND NOT EXISTS (SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND (li.lesson_date=d.lesson_date AND li.type='REGULAR' OR li.type='REPLACEMENT' AND li.original_occurrence_date=d.lesson_date AND li.status!='CANCELLED')))
  SELECT o.*, t.id AS recipient_teacher_id, t.english_name AS teacher_name, t.email AS teacher_email FROM (SELECT * FROM explicit UNION ALL SELECT * FROM regular) o
    JOIN teachers t ON (NOT o.team_slot AND t.id=o.teacher_id) OR (o.team_slot AND EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=o.class_id AND ct.teacher_id=t.id))
    WHERE t.status='ACTIVE' AND t.email IS NOT NULL AND btrim(t.email) ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
      AND EXISTS (SELECT 1 FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=o.class_id AND e.status='ACTIVE' AND st.status='ACTIVE')
    ORDER BY o.occurrence_key, (t.id=o.teacher_id) DESC, t.id`).bind(now.toISOString(), now.toISOString()).all<ReminderRecipient>();
  let sent = 0, failed = 0;
  // One email per address per occurrence, even if two Teacher records share an inbox.
  const addressed = new Set<string>();
  const recipients = result.results.filter((row) => {
    const recipient = `${row.occurrence_key}\n${row.teacher_email.trim().toLowerCase()}`;
    return !addressed.has(recipient) && Boolean(addressed.add(recipient));
  });
  for (const row of recipients) for (const type of REMINDER_TYPES) {
    const due = targetTime(row, type).getTime();
    if (now.getTime() < due || now.getTime() >= due + 10 * 60_000) continue;
    const deliveryId = crypto.randomUUID();
    const claim = await db.prepare(`INSERT INTO email_deliveries (id, occurrence_key, reminder_type, recipient_email, status, scheduled_for, attempt_count, last_attempt_at) VALUES (?, ?, ?, ?, 'SENDING', ?, 1, CURRENT_TIMESTAMP) ON CONFLICT (occurrence_key, reminder_type) DO UPDATE SET status='SENDING', attempt_count=email_deliveries.attempt_count+1, last_attempt_at=CURRENT_TIMESTAMP WHERE email_deliveries.status='FAILED' RETURNING id`).bind(deliveryId, reminderDeliveryKey(row), type, row.teacher_email, new Date(due).toISOString()).all();
    if (!claim.results.length) continue;
    const id = String(claim.results[0].id);
    try {
      const response = await deliverEmail(configuration, { to: row.teacher_email, ...reminderMessage(row, type, configuration.baseUrl) });
      await db.prepare("UPDATE email_deliveries SET status='SENT', provider_message_id=?, sent_at=CURRENT_TIMESTAMP, error_message=NULL WHERE id=?").bind(response.id ?? null, id).run();
      sent++;
    } catch (error) {
      await db.prepare("UPDATE email_deliveries SET status='FAILED', error_message=? WHERE id=?").bind(error instanceof Error ? error.message.slice(0, 500) : "Email delivery failed", id).run();
      failed++;
    }
  }
  const monthly = await processMonthlyNoteReminders(db, configuration, now);
  // Isolated so a weekly failure (for example, a pending migration) cannot
  // affect the class reminders or the monthly digest above.
  let weekly = { sent: 0, failed: 0, unconfirmed: 0 };
  try { weekly = await processWeeklyNoteReminders(db, configuration, now); }
  catch { console.error("scheduled_task_failed", { task: "weekly_lesson_note_reminders" }); }
  return { sent: sent + monthly.sent + weekly.sent, failed: failed + monthly.failed + weekly.failed, unconfirmed: monthly.unconfirmed + weekly.unconfirmed };
}


export const MONTHLY_NOTE_REMINDER = "MISSING_LESSON_NOTES_MONTHLY";
type MissingNoteLesson = {
  teacher_id: string; teacher_name: string; teacher_email: string;
  class_name: string; lesson_date: string; start_time: string; end_time: string;
};

export function monthlyNotePeriod(now: Date) {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (!local.endsWith("-01")) return null;
  const [year, month] = local.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
  return { start, end: local, month: start.slice(0, 7), scheduledFor: new Date(`${local}T00:00:00+08:00`).toISOString() };
}

export function monthlyNoteMessage(teacherName: string, month: string, lessons: MissingNoteLesson[], baseUrl: URL) {
  const title = `Lesson Notes missing — ${month}`;
  const details = lessons.map(row => `${row.class_name} · ${row.lesson_date} · ${row.start_time.slice(0,5)}–${row.end_time.slice(0,5)} (Malaysia time)`);
  const url = new URL("/", baseUrl).href;
  return {
    subject: `BrightPath — ${title}`,
    text: `Hello ${teacherName},\n\nThese completed lessons from ${month} have no Lesson Note:\n\n${details.join("\n")}\n\nYou can add or edit Lesson Notes in Attendance History without reopening Attendance.\n\nOpen BrightPath: ${url}`,
    html: shell(title, `<p>Hello ${escapeHtml(teacherName)},</p><p>These completed lessons have no Lesson Note:</p><ul>${details.map(detail=>`<li>${escapeHtml(detail)}</li>`).join("")}</ul><p>Add or edit Lesson Notes in Attendance History. Attendance stays finalized.</p>`, { label: "Open BrightPath", url }),
  };
}

type NoteSummary = ReturnType<typeof monthlyNoteMessage>;
type NoteSummaryDelivery = { key: string; reminderType: string; teacherId: string; email: string; scheduledFor: string; message: NoteSummary; idempotencyKey: string; maxAttempts?: number };

/** Claim one ledger row per Teacher/period and send its immutable snapshot. */
async function deliverNoteSummary(db: ApplicationDatabase, configuration: EmailConfiguration, now: Date, item: NoteSummaryDelivery): Promise<"sent" | "failed" | "unconfirmed" | "skipped"> {
  // The immutable snapshot makes any definite-rejection retry identical. The
  // unique ledger key and conditional claim serialize concurrent cron runs.
  const claim = await db.prepare(`INSERT INTO email_deliveries
    (id,occurrence_key,reminder_type,recipient_email,status,scheduled_for,message_payload,attempt_count,last_attempt_at)
    SELECT ?,?,?,?,'SENDING',?::timestamptz,?::jsonb,1,?::timestamptz FROM teachers t WHERE t.id=? AND t.status='ACTIVE' AND btrim(t.email)=?
    ON CONFLICT (occurrence_key,reminder_type) DO UPDATE SET status='SENDING',attempt_count=email_deliveries.attempt_count+1,last_attempt_at=excluded.last_attempt_at
    WHERE email_deliveries.status='FAILED' AND email_deliveries.recipient_email=excluded.recipient_email${item.maxAttempts ? ` AND email_deliveries.attempt_count<${Math.trunc(item.maxAttempts)}` : ""}
    RETURNING id,recipient_email,message_payload`)
    .bind(crypto.randomUUID(),item.key,item.reminderType,item.email,item.scheduledFor,JSON.stringify(item.message),now.toISOString(),item.teacherId,item.email)
    .all<{ id: string; recipient_email: string; message_payload: NoteSummary }>();
  if (!claim.results.length) return "skipped";
  const delivery = claim.results[0];
  try {
    const response = await deliverEmail(configuration, { to: delivery.recipient_email, ...delivery.message_payload }, {
      idempotencyKey: item.idempotencyKey, signal: AbortSignal.timeout(15_000),
    });
    if (!response?.id) throw new Error("Email result unconfirmed");
    await db.prepare("UPDATE email_deliveries SET status='SENT',provider_message_id=?,sent_at=?::timestamptz,error_message=NULL WHERE id=? AND status='SENDING'")
      .bind(response.id,now.toISOString(),delivery.id).run();
    return "sent";
  } catch (error) {
    // An accepted email with a lost response/DB acknowledgement must not be
    // resent, even after the provider's idempotency retention has elapsed.
    const rejected = error instanceof EmailDeliveryRejectedError && [400,401,403,404,405,413,415,422,429].includes(error.status);
    await db.prepare("UPDATE email_deliveries SET status=?,error_message=? WHERE id=? AND status='SENDING'")
      .bind(rejected ? "FAILED" : "SENDING",rejected ? error.message : "Delivery unconfirmed. Verify the provider before any manual retry.",delivery.id).run();
    return rejected ? "failed" : "unconfirmed";
  }
}

const groupByTeacher = (rows: MissingNoteLesson[]) => {
  const teachers = new Map<string, MissingNoteLesson[]>();
  for (const row of rows) teachers.set(row.teacher_id, [...(teachers.get(row.teacher_id) ?? []), row]);
  return teachers;
};

/** Runs through the existing reminder cron/transport/ledger, never an HTTP action. */
export async function processMonthlyNoteReminders(db: ApplicationDatabase, configuration: EmailConfiguration, now = new Date()) {
  const period = monthlyNotePeriod(now);
  const counts = { sent: 0, failed: 0, unconfirmed: 0 };
  if (!period) return counts;
  // Use the saved actual Teacher, with legacy occurrence/class fallback only
  // when absent. Do not email every current Teaching Team member for one lesson.
  const rows = await db.prepare(`SELECT t.id AS teacher_id,t.english_name AS teacher_name,btrim(t.email) AS teacher_email,
    c.name AS class_name,li.lesson_date::text,li.start_time::text,li.end_time::text
    FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
    JOIN teachers t ON t.id=COALESCE(s.teacher_id,li.substitute_teacher_id,li.teacher_id,c.teacher_id)
    WHERE s.status='CLOSED' AND li.status='COMPLETED' AND li.lesson_date>=?::date AND li.lesson_date<?::date
      AND COALESCE(s.lesson_note,'') !~ '[^[:space:]]'
      AND t.status='ACTIVE' AND btrim(t.email) ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
      AND c.status IN ('ACTIVE','ARCHIVED','REMOVED')
      AND NOT EXISTS(SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING') AND c.status='ARCHIVED')
      AND (c.teacher_id=t.id OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=t.id))
    ORDER BY t.id,li.lesson_date,li.start_time,c.name,li.id`).bind(period.start,period.end).all<MissingNoteLesson>();
  for (const [teacherId, lessons] of groupByTeacher(rows.results)) {
    const teacher = lessons[0];
    const outcome = await deliverNoteSummary(db, configuration, now, {
      key: `teacher:${teacherId}:missing-notes:${period.month}`, reminderType: MONTHLY_NOTE_REMINDER, teacherId,
      email: teacher.teacher_email, scheduledFor: period.scheduledFor,
      message: monthlyNoteMessage(teacher.teacher_name, period.month, lessons, configuration.baseUrl),
      idempotencyKey: `missing-lesson-notes/${teacherId}/${period.month}`,
    });
    if (outcome !== "skipped") counts[outcome]++;
  }
  return counts;
}

export const WEEKLY_NOTE_REMINDER = "MISSING_LESSON_NOTES_WEEKLY";
const WEEKLY_REMINDER_HOUR = 21; // Sunday 9:00 PM, Asia/Kuala_Lumpur

/**
 * From Sunday 21:00 until Sunday 23:59 Malaysia time, returns the Monday–Sunday
 * week ending that Sunday. The window lets a missed 5-minute tick catch up; the
 * durable ledger key keeps it to one email per Teacher per week.
 */
export function weeklyNotePeriod(now: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" })
    .formatToParts(now).map(part => [part.type, part.value]));
  if (parts.weekday !== "Sun" || Number(parts.hour) < WEEKLY_REMINDER_HOUR) return null;
  const sunday = `${parts.year}-${parts.month}-${parts.day}`;
  const day = (offset: number) => new Date(Date.parse(`${sunday}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const start = day(-6);
  // `end` is exclusive (the following Monday) so the whole Sunday is included.
  return { start, end: day(1), lastDay: sunday, week: start, scheduledFor: new Date(`${sunday}T${WEEKLY_REMINDER_HOUR}:00:00+08:00`).toISOString() };
}

export function weeklyNoteMessage(teacherName: string, period: { start: string; lastDay: string }, lessons: MissingNoteLesson[], baseUrl: URL) {
  const range = `${period.start} to ${period.lastDay}`;
  const title = `Lesson Notes missing — week of ${period.start}`;
  const details = lessons.map(row => `${row.class_name} · ${row.lesson_date} · ${row.start_time.slice(0,5)}–${row.end_time.slice(0,5)} (Malaysia time)`);
  const url = new URL("/", baseUrl).href;
  return {
    subject: `BrightPath — ${title}`,
    text: `Hello ${teacherName},\n\nThese lessons you conducted from ${range} have closed Attendance but no Lesson Note:\n\n${details.join("\n")}\n\nYou can add or edit Lesson Notes in Attendance History without reopening Attendance.\n\nOpen BrightPath: ${url}`,
    html: shell(title, `<p>Hello ${escapeHtml(teacherName)},</p><p>These lessons you conducted from ${escapeHtml(range)} have closed Attendance but no Lesson Note:</p><ul>${details.map(detail=>`<li>${escapeHtml(detail)}</li>`).join("")}</ul><p>Add or edit Lesson Notes in Attendance History. Attendance stays finalized.</p>`, { label: "Open BrightPath", url }),
  };
}

/**
 * Weekly digest on the same cron/transport/ledger as the monthly one. Read-only
 * against Attendance: it never reopens sessions or writes lesson data.
 */
export async function processWeeklyNoteReminders(db: ApplicationDatabase, configuration: EmailConfiguration, now = new Date()) {
  const period = weeklyNotePeriod(now);
  const counts = { sent: 0, failed: 0, unconfirmed: 0 };
  if (!period) return counts;
  // Recipient is the Teacher who actually conducted the lesson: the saved
  // session Teacher, else the exact occurrence Substitute, else the assigned
  // Teacher. They must still be on the Teaching Team or be that occurrence's
  // exact Substitute; nobody else on the team is emailed for it.
  const rows = await db.prepare(`SELECT t.id AS teacher_id,t.english_name AS teacher_name,btrim(t.email) AS teacher_email,
    c.name AS class_name,li.lesson_date::text,li.start_time::text,li.end_time::text
    FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
    JOIN teachers t ON t.id=COALESCE(s.teacher_id,li.substitute_teacher_id,li.teacher_id,c.teacher_id)
    WHERE s.status='CLOSED' AND li.status='COMPLETED' AND li.lesson_date>=?::date AND li.lesson_date<?::date
      AND COALESCE(s.lesson_note,'') !~ '[^[:space:]]'
      AND t.status='ACTIVE' AND btrim(t.email) ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'
      AND c.status IN ('ACTIVE','ARCHIVED','REMOVED')
      AND NOT EXISTS(SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING') AND c.status='ARCHIVED')
      AND (c.teacher_id=t.id OR li.substitute_teacher_id=t.id OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=t.id))
    ORDER BY t.id,li.lesson_date,li.start_time,c.name,li.id`).bind(period.start,period.end).all<MissingNoteLesson>();
  for (const [teacherId, lessons] of groupByTeacher(rows.results)) {
    const teacher = lessons[0];
    const outcome = await deliverNoteSummary(db, configuration, now, {
      key: `teacher:${teacherId}:missing-notes-weekly:${period.week}`, reminderType: WEEKLY_NOTE_REMINDER, teacherId,
      email: teacher.teacher_email, scheduledFor: period.scheduledFor,
      message: weeklyNoteMessage(teacher.teacher_name, period, lessons, configuration.baseUrl),
      idempotencyKey: `missing-lesson-notes-weekly/${teacherId}/${period.week}`,
      // Bounded: a definite rejection is retried on later ticks at most twice.
      maxAttempts: 3,
    });
    if (outcome !== "skipped") counts[outcome]++;
  }
  return counts;
}
