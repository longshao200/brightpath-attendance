import { getDb, requireUser } from "@/lib/server-auth";
import { getZoomAccessToken, getZoomMeeting, listZoomMeetings, listZoomUsers, ZoomApiError } from "@/lib/zoom-api";
import { normalizeZoomMeeting, schedulesMatch } from "@/lib/zoom-import.mjs";

type Row = Record<string, unknown>;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const safeError = (error: unknown) => error instanceof ZoomApiError ? { error: "Zoom could not load meetings.", providerStatus: error.status, providerCode: error.zoomCode } : { error: error instanceof Error && error.message === "zoom_not_configured" ? "Zoom is not configured." : "Unable to import Zoom meetings." };

async function admin(request: Request) {
  const user = await requireUser(request);
  if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") throw new Response(JSON.stringify({ error: "Only the Main Admin can import Zoom meetings." }), { status: 403, headers: { "content-type": "application/json" } });
  return user;
}

export async function GET(request: Request) {
  try {
    await admin(request);
    const db = getDb();
    const token = await getZoomAccessToken();
    const users = (await listZoomUsers(token)).data.users;
    const meetingGroups = await Promise.all(users.map(async (host) => ({ host, meetings: (await listZoomMeetings(token, host.id)).data.meetings })));
    const [mappings, classes, teachers] = await Promise.all([
      db.prepare(`SELECT m.*,c.name AS class_name,c.weekly_day,c.start_time,c.end_time FROM zoom_class_mappings m LEFT JOIN classes c ON c.id=m.class_id`).all<Row>(),
      db.prepare("SELECT id,name,teacher_id,weekly_day,start_date,start_time,end_time,platform_type FROM classes WHERE status='ACTIVE' ORDER BY name").all<Row>(),
      db.prepare("SELECT id,english_name FROM teachers WHERE status='ACTIVE' ORDER BY english_name").all<Row>(),
    ]);
    const mappingByMeeting = new Map(mappings.results.map((row) => [String(row.zoom_meeting_id), row]));
    const meetings = meetingGroups.flatMap(({ host, meetings: rows }) => rows.map((meeting) => {
      const normalized = normalizeZoomMeeting(meeting, host.display_name || `${host.first_name ?? ""} ${host.last_name ?? ""}`.trim() || host.email || "Unknown Zoom host");
      const mapping = mappingByMeeting.get(normalized.meetingId);
      const linkedClass = mapping?.class_id ? classes.results.find((row) => row.id === mapping.class_id) : null;
      return { ...normalized, disposition: mapping?.disposition ?? "UNLINKED", classId: mapping?.class_id ?? null, className: mapping?.class_name ?? null, reconciliationState: linkedClass && !schedulesMatch(normalized, linkedClass) ? "SCHEDULE_MISMATCH" : mapping?.reconciliation_state ?? (normalized.supported ? "MATCHED" : "UNSUPPORTED_RECURRENCE") };
    }));
    return Response.json({ meetings, classes: classes.results, teachers: teachers.results }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await admin(request);
    const body = await request.json() as Row;
    const action = clean(body.action), meetingId = clean(body.meetingId), hostId = clean(body.hostId), topic = clean(body.topic);
    if (!meetingId) return Response.json({ error: "Zoom meeting is required." }, { status: 400 });
    const db = getDb();
    const existing = await db.prepare("SELECT disposition,class_id FROM zoom_class_mappings WHERE zoom_meeting_id=? LIMIT 1").bind(meetingId).first<Row>();
    if (existing) return Response.json({ error: existing.disposition === "LINKED" ? "This Zoom meeting is already linked." : "This Zoom meeting is already ignored." }, { status: 409 });
    if (action === "ignore") {
      await db.prepare("INSERT INTO zoom_class_mappings (zoom_meeting_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,'IGNORED','MATCHED',?)").bind(meetingId, hostId || null, topic || null, user.id).run();
      return Response.json({ ok: true, disposition: "IGNORED" });
    }
    if (action === "link") {
      const classId = clean(body.classId);
      const classRow = await db.prepare("SELECT id,weekly_day,start_time,end_time,platform_type FROM classes WHERE id=? AND status='ACTIVE' LIMIT 1").bind(classId).first<Row>();
      if (!classRow || classRow.platform_type !== "ZOOM") return Response.json({ error: "Select an active Zoom Class." }, { status: 400 });
      const token = await getZoomAccessToken();
      const normalized = normalizeZoomMeeting((await getZoomMeeting(token, Number(meetingId))).data);
      if (!schedulesMatch(normalized, classRow)) return Response.json({ error: "Zoom and BrightPath schedules differ. Keep BrightPath unchanged and review the mismatch before linking.", code: "SCHEDULE_MISMATCH" }, { status: 409 });
      await db.prepare("INSERT INTO zoom_class_mappings (zoom_meeting_id,class_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?, 'LINKED','MATCHED',?)").bind(meetingId, classId, hostId || null, topic || null, user.id).run();
      return Response.json({ ok: true, disposition: "LINKED", classId });
    }
    return Response.json({ error: "Unsupported import action." }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: 500 });
  }
}
