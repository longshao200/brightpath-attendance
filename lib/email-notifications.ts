import type { ApplicationDatabase } from "@/lib/database";
import { malaysiaLessonWindow } from "@/lib/lesson-time";
import { testEmailConfiguration } from '@/lib/test-provider-network';
import { emailLinkBase, emailPortalBaseUrls } from "@/lib/portal-urls";

export const REMINDER_TYPES = ["CLASS_30_MIN", "CLASS_5_MIN", "CLASS_END_5_MIN"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

export type EmailConfiguration = { apiKey: string; from: string; baseUrl: URL; portalBaseUrls?: { TEACHER: URL | null; ADMIN: URL | null }; testTransport?: (url: string, init: RequestInit) => Promise<Response> };

export function stagingEmailConfiguration(runtime: Record<string, unknown>): EmailConfiguration {
  if (runtime.ENVIRONMENT === 'test') return testEmailConfiguration(runtime);
  if (runtime.ENVIRONMENT !== "staging") throw new Error("BrightPath notifications are only enabled in staging.");
  const apiKey = String(runtime.RESEND_API_KEY ?? "");
  const from = String(runtime.NOTIFICATION_FROM_EMAIL ?? runtime.PASSWORD_RESET_FROM_EMAIL ?? "");
  const rawBaseUrl = String(runtime.APP_BASE_URL ?? "");
  if (!apiKey || !from || !rawBaseUrl) throw new Error("Email notifications are not configured.");
  const baseUrl = new URL(rawBaseUrl);
  if (baseUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS.");
  return { apiKey, from, baseUrl, portalBaseUrls: emailPortalBaseUrls(runtime) };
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

export async function processDueReminders(db: ApplicationDatabase, configuration: EmailConfiguration, now = new Date()) {
  // PostgreSQL-only query: this module is invoked solely by the staging Hyperdrive scheduled handler.
  const result = await db.prepare(`WITH dates AS (SELECT generate_series((?::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 1, (?::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date + 1, interval '1 day')::date AS lesson_date),
  explicit AS (SELECT 'instance:' || li.id AS occurrence_key, c.name AS class_name, li.lesson_date::text, li.start_time::text, li.end_time::text, li.type AS lesson_type, c.teacher_id FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE c.status='ACTIVE' AND li.status NOT IN ('CANCELLED','REPLACED')),
  regular AS (SELECT 'regular:' || c.id || ':' || d.lesson_date::text AS occurrence_key, c.name AS class_name, d.lesson_date::text, c.start_time::text, c.end_time::text, 'REGULAR' AS lesson_type, c.teacher_id FROM classes c CROSS JOIN dates d WHERE c.status='ACTIVE' AND d.lesson_date>=c.start_date AND extract(dow from d.lesson_date)=c.weekly_day AND NOT EXISTS (SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND (li.lesson_date=d.lesson_date AND li.type='REGULAR' OR li.type='REPLACEMENT' AND li.original_occurrence_date=d.lesson_date AND li.status!='CANCELLED')))
  SELECT o.*, t.english_name AS teacher_name, t.email AS teacher_email FROM (SELECT * FROM explicit UNION ALL SELECT * FROM regular) o JOIN teachers t ON t.id=o.teacher_id WHERE t.status='ACTIVE' AND t.email IS NOT NULL AND btrim(t.email) ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'`).bind(now.toISOString(), now.toISOString()).all<Occurrence>();
  let sent = 0, failed = 0;
  for (const row of result.results) for (const type of REMINDER_TYPES) {
    const due = targetTime(row, type).getTime();
    if (now.getTime() < due || now.getTime() >= due + 10 * 60_000) continue;
    const deliveryId = crypto.randomUUID();
    const claim = await db.prepare(`INSERT INTO email_deliveries (id, occurrence_key, reminder_type, recipient_email, status, scheduled_for, attempt_count, last_attempt_at) VALUES (?, ?, ?, ?, 'SENDING', ?, 1, CURRENT_TIMESTAMP) ON CONFLICT (occurrence_key, reminder_type) DO UPDATE SET status='SENDING', attempt_count=email_deliveries.attempt_count+1, last_attempt_at=CURRENT_TIMESTAMP WHERE email_deliveries.status='FAILED' RETURNING id`).bind(deliveryId, row.occurrence_key, type, row.teacher_email, new Date(due).toISOString()).all();
    if (!claim.results.length) continue;
    const id = String(claim.results[0].id);
    try {
      const response = await deliverEmail(configuration, { to: row.teacher_email, ...reminderMessage(row, type, emailLinkBase(configuration, "TEACHER")) });
      await db.prepare("UPDATE email_deliveries SET status='SENT', provider_message_id=?, sent_at=CURRENT_TIMESTAMP, error_message=NULL WHERE id=?").bind(response.id ?? null, id).run();
      sent++;
    } catch (error) {
      await db.prepare("UPDATE email_deliveries SET status='FAILED', error_message=? WHERE id=?").bind(error instanceof Error ? error.message.slice(0, 500) : "Email delivery failed", id).run();
      failed++;
    }
  }
  const monthly = await processMonthlyNoteReminders(db, configuration, now);
  return { sent: sent + monthly.sent, failed: failed + monthly.failed, unconfirmed: monthly.unconfirmed };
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

/** Runs through the existing reminder cron/transport/ledger, never an HTTP action. */
export async function processMonthlyNoteReminders(db: ApplicationDatabase, configuration: EmailConfiguration, now = new Date()) {
  const period = monthlyNotePeriod(now);
  let sent = 0, failed = 0, unconfirmed = 0;
  if (!period) return { sent, failed, unconfirmed };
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
  const teachers = new Map<string, MissingNoteLesson[]>();
  for (const row of rows.results) teachers.set(row.teacher_id, [...(teachers.get(row.teacher_id) ?? []), row]);
  for (const [teacherId, lessons] of teachers) {
    const teacher = lessons[0];
    const key = `teacher:${teacherId}:missing-notes:${period.month}`;
    const message = monthlyNoteMessage(teacher.teacher_name, period.month, lessons, emailLinkBase(configuration, "TEACHER"));
    // The immutable snapshot makes any definite-rejection retry identical. The
    // unique ledger key and conditional claim serialize concurrent cron runs.
    const claim = await db.prepare(`INSERT INTO email_deliveries
      (id,occurrence_key,reminder_type,recipient_email,status,scheduled_for,message_payload,attempt_count,last_attempt_at)
      SELECT ?,?,?,?,'SENDING',?::timestamptz,?::jsonb,1,?::timestamptz FROM teachers t WHERE t.id=? AND t.status='ACTIVE' AND btrim(t.email)=?
      ON CONFLICT (occurrence_key,reminder_type) DO UPDATE SET status='SENDING',attempt_count=email_deliveries.attempt_count+1,last_attempt_at=excluded.last_attempt_at
      WHERE email_deliveries.status='FAILED' AND email_deliveries.recipient_email=excluded.recipient_email
      RETURNING id,recipient_email,message_payload`)
      .bind(crypto.randomUUID(),key,MONTHLY_NOTE_REMINDER,teacher.teacher_email,period.scheduledFor,JSON.stringify(message),now.toISOString(),teacherId,teacher.teacher_email)
      .all<{ id: string; recipient_email: string; message_payload: ReturnType<typeof monthlyNoteMessage> }>();
    if (!claim.results.length) continue;
    const delivery = claim.results[0];
    try {
      const response = await deliverEmail(configuration, { to: delivery.recipient_email, ...delivery.message_payload }, {
        idempotencyKey: `missing-lesson-notes/${teacherId}/${period.month}`, signal: AbortSignal.timeout(15_000),
      });
      if (!response?.id) throw new Error("Email result unconfirmed");
      await db.prepare("UPDATE email_deliveries SET status='SENT',provider_message_id=?,sent_at=?::timestamptz,error_message=NULL WHERE id=? AND status='SENDING'")
        .bind(response.id,now.toISOString(),delivery.id).run();
      sent++;
    } catch (error) {
      // An accepted email with a lost response/DB acknowledgement must not be
      // resent, even after the provider's idempotency retention has elapsed.
      const rejected = error instanceof EmailDeliveryRejectedError && [400,401,403,404,405,413,415,422,429].includes(error.status);
      await db.prepare("UPDATE email_deliveries SET status=?,error_message=? WHERE id=? AND status='SENDING'")
        .bind(rejected ? "FAILED" : "SENDING",rejected ? error.message : "Delivery unconfirmed. Verify the provider before any manual retry.",delivery.id).run();
      if (rejected) failed++; else unconfirmed++;
    }
  }
  return { sent, failed, unconfirmed };
}
