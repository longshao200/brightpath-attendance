import { getDb } from "@/lib/server-auth";
import { malaysiaLessonWindow } from "@/lib/lesson-time";
import { removeZoomBookingMeeting } from "@/lib/zoom-one-off-booking";
import { ZoomApiError } from "@/lib/zoom-api";

type Failure = { bookingId: string; providerAccountKey: string | null; providerMeetingId: string | null; providerStatus: number | null; providerCode: number | null };

/** One-off identities are retained; provider_status=CANCELLED is the retry receipt. */
export async function removeFutureZoomClassBookings(classId: string, now = Date.now()) {
  const today = new Date(now).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
  const bookings = await getDb().prepare(`SELECT id,class_id,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id,provider_status
    FROM zoom_booking_requests WHERE class_id=? AND status='BOOKED' AND lesson_type IN ('EXTRA','REPLACEMENT')
      AND lesson_date>=? AND (provider_status IS NULL OR provider_status!='CANCELLED') ORDER BY id`)
    .bind(classId, today).all<Record<string, unknown>>();
  const failures: Failure[] = [];
  let removed = 0;
  await Promise.all(bookings.results.map(async (booking) => {
    try {
      const start = malaysiaLessonWindow(String(booking.lesson_date), String(booking.start_time), String(booking.end_time)).start.getTime();
      if (!Number.isFinite(start)) throw new Error("zoom_booking_schedule_invalid");
      if (start < now) return;
      if (!booking.provider_meeting_id || !booking.provider_account_key) throw new Error("zoom_booking_provider_identity_missing");
      const result = await removeZoomBookingMeeting(booking);
      if (result.status !== "REMOVED") throw new Error("zoom_booking_cleanup_incomplete");
      removed++;
    } catch (error) {
      failures.push({ bookingId: String(booking.id), providerAccountKey: booking.provider_account_key ? String(booking.provider_account_key) : null,
        providerMeetingId: booking.provider_meeting_id ? String(booking.provider_meeting_id) : null,
        providerStatus: error instanceof ZoomApiError ? error.status : null, providerCode: error instanceof ZoomApiError ? error.zoomCode : null });
    }
  }));
  failures.sort((a, b) => a.bookingId.localeCompare(b.bookingId));
  return { status: failures.length ? "FAILED" as const : removed ? "CLEANED" as const : "SKIPPED" as const, removed, failed: failures.length, failures };
}
