import { isZoomProviderAccountKey, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";
import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, deleteZoomMeeting, getZoomAccessToken, getZoomMeeting, listZoomUsers, type ZoomProviderAccountKey, ZoomApiError } from "@/lib/zoom-api";

type Row = Record<string, unknown>;
const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";

const providerRoute = (key: ZoomProviderAccountKey) => key === "ZOOM_ACCOUNT_1"
  ? "ZOOM_ACCOUNT_ID/ZOOM_CLIENT_ID/ZOOM_CLIENT_SECRET"
  : `${key}_ACCOUNT_ID/${key}_CLIENT_ID/${key}_CLIENT_SECRET`;

function diagnostic(event: string, providerAccountKey: ZoomProviderAccountKey, details: Record<string, unknown> = {}) {
  console.info("zoom_one_off_provider", { event, providerAccountKey, providerRoute: providerRoute(providerAccountKey), ...details });
}

export function selectZoomBookingHost(users: Array<{ id?: unknown; type?: unknown }>) {
  return users
    .filter((user) => typeof user.id === "string" && user.id.trim().length > 0)
    .sort((left, right) => {
      const licensedPreference = Number(right.type === 2) - Number(left.type === 2);
      return licensedPreference || String(left.id).localeCompare(String(right.id));
    })[0];
}

function durationMinutes(start: unknown, end: unknown) {
  const parse = (value: unknown) => {
    const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/);
    if (!match) throw new Error("zoom_booking_schedule_invalid");
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const duration = parse(end) - parse(start);
  if (duration <= 0) throw new Error("zoom_booking_schedule_invalid");
  return duration;
}

function providerInput(booking: Row) {
  return {
    topic: `${String(booking.class_name)} · ${String(booking.lesson_type === "REPLACEMENT" ? "Replacement" : "Extra Lesson")}`,
    startTime: `${String(booking.lesson_date)}T${String(booking.start_time).slice(0, 5)}:00`,
    duration: durationMinutes(booking.start_time, booking.end_time),
    timezone: MALAYSIA_TIMEZONE,
  };
}

function accountKey(value: unknown): ZoomProviderAccountKey {
  if (!isZoomProviderAccountKey(value)) throw new Error("zoom_provider_account_invalid");
  return value;
}

async function verifyExactMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: string) {
  const result = await getZoomMeeting(providerAccountKey, token, Number(meetingId));
  if (String(result.data.id) !== meetingId) throw new Error("zoom_booking_provider_identity_mismatch");
  return result.data;
}

/** Explicit lifecycle operation. Schedule rendering must never call this function. */
export async function createOrVerifyZoomBookingMeeting(booking: Row) {
  const db = getDb();
  const bookingId = String(booking.id);
  const providerAccountKey = accountKey(booking.provider_account_key);
  diagnostic("account_selected", providerAccountKey);
  let token: string;
  try {
    token = await getZoomAccessToken(providerAccountKey);
    diagnostic("token_acquisition", providerAccountKey, { success: true });
  } catch (error) {
    diagnostic("token_acquisition", providerAccountKey, { success: false, providerStatus: error instanceof ZoomApiError ? error.status : null });
    diagnostic("lifecycle_complete", providerAccountKey, { state: "FAILED" });
    throw error;
  }
  const persistedMeetingId = String(booking.provider_meeting_id ?? "").trim();
  if (persistedMeetingId) {
    try {
      const meeting = await verifyExactMeeting(providerAccountKey, token, persistedMeetingId);
      diagnostic("verification", providerAccountKey, { success: true, meetingIdPresent: true });
      diagnostic("lifecycle_complete", providerAccountKey, { state: "BOOKED" });
      return { meetingId: persistedMeetingId, meeting, reused: true };
    } catch (error) {
      diagnostic("verification", providerAccountKey, { success: false, meetingIdPresent: true, providerStatus: error instanceof ZoomApiError ? error.status : null });
      if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) {
        await db.prepare("UPDATE zoom_booking_requests SET provider_status='PROVIDER_MISSING',updated_at=CURRENT_TIMESTAMP WHERE id=? AND provider_account_key=? AND provider_meeting_id=?")
          .bind(bookingId, providerAccountKey, persistedMeetingId).run();
      }
      throw error;
    }
  }

  const users = (await listZoomUsers(providerAccountKey, token)).data.users;
  diagnostic("host_discovery", providerAccountKey, { count: users.length });
  const host = selectZoomBookingHost(users);
  if (!host) throw new Error("zoom_host_unavailable");
  const created = await createZoomMeeting(providerAccountKey, token, host.id, providerInput(booking));
  const meetingId = String(created.data.id);
  diagnostic("meeting_create", providerAccountKey, { httpStatus: created.status, meetingIdPresent: Boolean(meetingId) });
  try {
    const persisted = await db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='CREATING',updated_at=CURRENT_TIMESTAMP WHERE id=? AND provider_account_key=? AND provider_meeting_id IS NULL")
      .bind(meetingId, bookingId, providerAccountKey).run();
    if (persisted.meta.changes !== 1) {
      await deleteZoomMeeting(providerAccountKey, token, created.data.id).catch(() => undefined);
      const winner = await db.prepare("SELECT provider_meeting_id FROM zoom_booking_requests WHERE id=? AND provider_account_key=? LIMIT 1").bind(bookingId, providerAccountKey).first<Row>();
      const winnerId = String(winner?.provider_meeting_id ?? "");
      if (!winnerId) throw new Error("zoom_booking_provider_identity_conflict");
      const meeting = await verifyExactMeeting(providerAccountKey, token, winnerId);
      diagnostic("verification", providerAccountKey, { success: true, meetingIdPresent: true });
      diagnostic("lifecycle_complete", providerAccountKey, { state: "BOOKED" });
      return { meetingId: winnerId, meeting, reused: true };
    }
  } catch (error) {
    await deleteZoomMeeting(providerAccountKey, token, created.data.id).catch(() => undefined);
    throw error;
  }

  try {
    const meeting = await verifyExactMeeting(providerAccountKey, token, meetingId);
    diagnostic("verification", providerAccountKey, { success: true, meetingIdPresent: true });
    diagnostic("lifecycle_complete", providerAccountKey, { state: "BOOKED" });
    return { meetingId, meeting, reused: false };
  } catch (error) {
    diagnostic("verification", providerAccountKey, { success: false, meetingIdPresent: true, providerStatus: error instanceof ZoomApiError ? error.status : null });
    const removed = await deleteZoomMeeting(providerAccountKey, token, created.data.id).then(() => true).catch(() => false);
    await db.prepare(`UPDATE zoom_booking_requests SET provider_status='FAILED',provider_meeting_id=${removed ? "NULL" : "provider_meeting_id"},updated_at=CURRENT_TIMESTAMP WHERE id=? AND provider_account_key=? AND provider_meeting_id=?`)
      .bind(bookingId, providerAccountKey, meetingId).run().catch(() => undefined);
    diagnostic("lifecycle_complete", providerAccountKey, { state: "FAILED" });
    throw error;
  }
}

/** Host-verified accounts (3 and the new Account 2): one-off bookings carry a verified host in the Replacement receipt. */
export async function savedZoomReplacementHost(bookingId: unknown, account: string, meetingId: string) {
  const row = await getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_BOOKING'")
    .bind(`zoom-replacement-booking:${String(bookingId)}`).first<Row>();
  const receipt = row ? JSON.parse(String(row.metadata)) as Row : null;
  if (receipt?.account !== account || receipt.meetingId !== meetingId || typeof receipt.hostId !== "string" || !receipt.hostId.trim()) {
    throw new Error("zoom_booking_provider_identity_mismatch");
  }
  return receipt.hostId;
}

/** Deletes only a booking's persisted, account-qualified one-off provider identity. */
export async function removeZoomBookingMeeting(booking: Row) {
  const meetingId = String(booking.provider_meeting_id ?? "").trim();
  if (!meetingId) return { status: "SKIPPED" as const };
  if (booking.provider_status === "CANCELLED") return { status: "REMOVED" as const, meetingId };
  const providerAccountKey = accountKey(booking.provider_account_key);
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    if (zoomAccountRequiresHostIdentity(providerAccountKey)) {
      const hostId = await savedZoomReplacementHost(booking.id, providerAccountKey, meetingId);
      const meeting = await verifyExactMeeting(providerAccountKey, token, meetingId);
      if (meeting.host_id !== hostId) throw new Error("zoom_booking_provider_identity_mismatch");
    }
    await deleteZoomMeeting(providerAccountKey, token, Number(meetingId));
  } catch (error) {
    if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) throw error;
  }
  await getDb().prepare("UPDATE zoom_booking_requests SET provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND provider_account_key=? AND provider_meeting_id=?")
    .bind(booking.id, providerAccountKey, meetingId).run();
  return { status: "REMOVED" as const, meetingId };
}
