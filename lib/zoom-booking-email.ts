import type { ApplicationDatabase } from "@/lib/database";
import { deliverEmail, stagingEmailConfiguration } from "@/lib/email-notifications";
import { zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";

// Called only by the winning new Teacher PENDING insert, never by retries or
// approval/lifecycle actions. The booking primary key is the durable dedupe gate.
export async function notifyPendingZoomBooking(db: ApplicationDatabase, runtime: Record<string, unknown>, bookingId: string) {
  try {
    const configuration = stagingEmailConfiguration(runtime);
    const row = await db.prepare(`SELECT c.name AS class_name,t.english_name AS teacher_name,z.lesson_type,z.lesson_date,z.start_time,z.end_time,z.provider_account_key,
      (SELECT recovery_email FROM accounts WHERE role='MAIN_ADMIN' AND status='ACTIVE' ORDER BY created_at,id LIMIT 1) AS admin_email
      FROM zoom_booking_requests z JOIN classes c ON c.id=z.class_id JOIN teachers t ON t.id=z.teacher_id WHERE z.id=?`).bind(bookingId).first<Record<string, unknown>>();
    const recipient = String(row?.admin_email ?? "").trim();
    if (!row || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error("Main Admin email unavailable");
    const date = row.lesson_date instanceof Date ? row.lesson_date.toISOString().slice(0,10) : String(row.lesson_date).slice(0,10);
    const url = new URL("/",configuration.baseUrl);
    url.searchParams.set("zoomBooking",bookingId);
    url.searchParams.set("zoomDate",date);
    const details = [
      ["Class",String(row.class_name)], ["Teacher",String(row.teacher_name)],
      ["Booking Type",String(row.lesson_type)], ["Date",date],
      ["Time",`${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)} (Malaysia time)`],
      ["Zoom Account",zoomProviderAccountLabel(row.provider_account_key)],
    ];
    const escape = (value: string) => value.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);
    const instruction = "Sign in to BrightPath as Main Admin to review this request and Approve or Reject. This email is notification only.";
    const result = await deliverEmail(configuration,{
      to:recipient, subject:"BrightPath — New Zoom Booking request",
      text:`A new Zoom Booking request is pending approval.\n\n${details.map(([label,value])=>`${label}: ${value}`).join('\n')}\n\n${instruction}\n\nReview request: ${url.href}`,
      html:`<h1>New Zoom Booking request</h1><p>Pending Main Admin approval.</p><dl>${details.map(([label,value])=>`<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl><p>${instruction}</p><p><a href="${escape(url.href)}">Review in BrightPath</a></p>`,
    },{idempotencyKey:`zoom-booking-pending/${bookingId}`,signal:AbortSignal.timeout(15_000)});
    if (!result?.id) throw new Error("Email result unconfirmed");
    console.info("brightpath_zoom_booking_email",{outcome:"accepted"});
  } catch {
    // Do not leak recipients/provider responses or reject the saved booking.
    // No automatic re-send: a timeout may already have delivered the email.
    console.error("brightpath_zoom_booking_email",{outcome:"failed_or_unconfirmed"});
  }
}
