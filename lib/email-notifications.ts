import type { ApplicationDatabase } from "@/lib/database";
import { malaysiaLessonWindow } from "@/lib/lesson-time";

export const REMINDER_TYPES = ["CLASS_30_MIN", "CLASS_5_MIN", "CLASS_END_5_MIN"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

export type EmailConfiguration = { apiKey: string; from: string; baseUrl: URL };

export function stagingEmailConfiguration(runtime: Record<string, unknown>): EmailConfiguration {
  if (runtime.ENVIRONMENT !== "staging") throw new Error("BrightPath notifications are only enabled in staging.");
  const apiKey = String(runtime.RESEND_API_KEY ?? "");
  const from = String(runtime.NOTIFICATION_FROM_EMAIL ?? runtime.PASSWORD_RESET_FROM_EMAIL ?? "");
  const rawBaseUrl = String(runtime.APP_BASE_URL ?? "");
  if (!apiKey || !from || !rawBaseUrl) throw new Error("Email notifications are not configured.");
  const baseUrl = new URL(rawBaseUrl);
  if (baseUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS.");
  return { apiKey, from, baseUrl };
}

export async function deliverEmail(configuration: EmailConfiguration, message: { to: string; subject: string; text: string; html: string }, options: { idempotencyKey?: string; signal?: AbortSignal } = {}) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${configuration.apiKey}`, "content-type": "application/json", ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}) },
    ...(options.signal ? { signal: options.signal } : {}),
    body: JSON.stringify({ from: configuration.from, ...message, to: [message.to] }),
  });
  if (!response.ok) throw new Error(`Resend rejected the email (${response.status}).`);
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
  return { subject: "BrightPath — Class ends in 10 minutes", text: `${row.class_name}\n\nBefore finishing:\n\nReview attendance\nComplete Lesson Note\nClose Attendance`, html: shell("Class ends in 10 minutes", `<p><strong>${escapeHtml(row.class_name)}</strong></p><p>Before finishing:</p><ul><li>Review attendance</li><li>Complete Lesson Note</li><li>Close Attendance</li></ul>`, { label: "Open Live Attendance", url: url.href }) };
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
      const response = await deliverEmail(configuration, { to: row.teacher_email, ...reminderMessage(row, type, configuration.baseUrl) });
      await db.prepare("UPDATE email_deliveries SET status='SENT', provider_message_id=?, sent_at=CURRENT_TIMESTAMP, error_message=NULL WHERE id=?").bind(response.id ?? null, id).run();
      sent++;
    } catch (error) {
      await db.prepare("UPDATE email_deliveries SET status='FAILED', error_message=? WHERE id=?").bind(error instanceof Error ? error.message.slice(0, 500) : "Email delivery failed", id).run();
      failed++;
    }
  }
  return { sent, failed };
}
