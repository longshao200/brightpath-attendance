import { env } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import { getZoomAccessToken, getZoomMeeting, listZoomMeetings, listZoomUsers, ZOOM_ACCOUNT_1, ZOOM_ACCOUNT_2, type ZoomProviderAccountKey, ZoomApiError } from "@/lib/zoom-api";
import { groupZoomImportCandidates, normalizeZoomMeeting, schedulesMatch } from "@/lib/zoom-import.mjs";
import { mapWithConcurrency } from "@/lib/bounded-concurrency.mjs";
import { zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";

type Row = Record<string, unknown>;
type ImportStage = "user_authorization" | "database_initialization" | "zoom_oauth_token_acquisition" | "list_zoom_users" | "list_zoom_meetings" | "get_zoom_meeting_details" | "query_zoom_class_mappings" | "query_classes" | "query_teachers" | "meeting_normalization";
const ZOOM_REQUEST_CONCURRENCY = 5;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const providerAccount = (value: unknown): ZoomProviderAccountKey | null => value === "ZOOM_ACCOUNT_1" || value === "ZOOM_ACCOUNT_2" ? value : null;
const safeError = (error: unknown) => error instanceof ZoomApiError ? { error: "Zoom could not load meetings.", providerStatus: error.status, providerCode: error.zoomCode } : { error: error instanceof Error && error.message === "zoom_not_configured" ? "Zoom is not configured." : "Unable to import Zoom meetings." };

function diagnosticMessage(error: unknown) {
  if (error instanceof Response) return `HTTP ${error.status} response`;
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/\S+/gi, "[redacted-url]")
    .replace(/\b(?:authorization|password|secret|token|client[_-]?id|account[_-]?id)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b(?:basic|bearer)\s+\S+/gi, "$1 [redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 300);
}

function logGetFailure(stage: ImportStage, error: unknown, context: { hostIndex?: number } = {}) {
  const runtime = env as unknown as { ENVIRONMENT?: string };
  if (runtime.ENVIRONMENT !== "staging") return;
  const databaseCode = typeof (error as { code?: unknown })?.code === "string" && /^[A-Z0-9]{5}$/.test((error as { code: string }).code)
    ? (error as { code: string }).code
    : undefined;
  console.error("zoom_import_get_failed", {
    route: "zoom-import",
    stage,
    ...context,
    errorName: error instanceof Error ? error.name : error instanceof Response ? "Response" : typeof error,
    errorMessage: diagnosticMessage(error),
    ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}),
    ...(databaseCode ? { databaseCode } : {}),
  });
}

function logRecurrenceShape(source: "list" | "detail", meeting: Row) {
  const runtime = env as unknown as { ENVIRONMENT?: string };
  if (runtime.ENVIRONMENT !== "staging") return;
  const recurrence = meeting.recurrence && typeof meeting.recurrence === "object" ? meeting.recurrence as Row : null;
  const occurrences = Array.isArray(meeting.occurrences) ? meeting.occurrences as Row[] : [];
  console.info("zoom_import_recurrence_shape", {
    route: "zoom-import",
    source,
    maskedMeetingId: `••••${String(meeting.id ?? "").slice(-4)}`,
    meetingType: typeof meeting.type === "number" ? meeting.type : null,
    timezone: typeof meeting.timezone === "string" ? meeting.timezone : null,
    hasStartTime: typeof meeting.start_time === "string" && Boolean(meeting.start_time),
    hasDuration: typeof meeting.duration === "number" && Number.isFinite(meeting.duration),
    hasRecurrence: Boolean(recurrence),
    recurrenceType: recurrence?.type ?? null,
    recurrenceInterval: recurrence?.repeat_interval ?? null,
    recurrenceWeeklyDays: recurrence?.weekly_days ?? null,
    recurrenceEndType: recurrence?.end_type ?? null,
    hasOccurrences: occurrences.length > 0,
    occurrenceCount: occurrences.length,
    occurrencesHaveStartTime: occurrences.some((occurrence) => typeof occurrence.start_time === "string" && Boolean(occurrence.start_time)),
  });
}

async function importUser(request: Request) {
  const user = await requireUser(request);
  if (user.role !== "MAIN_ADMIN" && (user.role !== "TEACHER" || !user.teacherId)) throw new Response(JSON.stringify({ error: "Zoom Import access requires an active Teacher or Main Admin account." }), { status: 403, headers: { "content-type": "application/json" } });
  return user;
}

async function canManageClass(db: ReturnType<typeof getDb>, user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  if (user.role === "MAIN_ADMIN") return true;
  if (!user.teacherId) return false;
  return Boolean(await db.prepare(`SELECT 1 FROM classes c WHERE c.id=? AND c.status='ACTIVE' AND (
    c.teacher_id=? OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
    OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_teachers st ON st.slot_id=ws.id WHERE ws.class_id=c.id AND st.teacher_id=?)) LIMIT 1`)
    .bind(classId, user.teacherId, user.teacherId, user.teacherId).first());
}

async function loadProviderAccount(providerAccountKey: ZoomProviderAccountKey) {
  const token = await getZoomAccessToken(providerAccountKey);
  const users = (await listZoomUsers(providerAccountKey, token)).data.users;
  const listedGroups = await mapWithConcurrency(users, ZOOM_REQUEST_CONCURRENCY, async (host, hostIndex) => ({
    host,
    hostIndex,
    meetings: (await listZoomMeetings(providerAccountKey, token, host.id)).data.meetings,
  }));
  const listedEntries = listedGroups.flatMap(({ host, hostIndex, meetings }) => meetings.map((meeting) => ({ host, hostIndex, meeting })));
  const hydratedEntries = await mapWithConcurrency(listedEntries, ZOOM_REQUEST_CONCURRENCY, async ({ host, hostIndex, meeting: listedMeeting }) => {
    logRecurrenceShape("list", listedMeeting as unknown as Row);
    const listed = listedMeeting as unknown as Row;
    const parentMeetingId = listed.parent_meeting_id ?? listed.recurring_meeting_id ?? listed.id;
    if (listedMeeting.type === 8 && Number.isSafeInteger(Number(parentMeetingId))) {
      try {
        const detailedMeeting = (await getZoomMeeting(providerAccountKey, token, Number(parentMeetingId))).data;
        logRecurrenceShape("detail", detailedMeeting as unknown as Row);
        return { host, meeting: detailedMeeting };
      } catch (error) {
        logGetFailure("get_zoom_meeting_details", error, { hostIndex });
      }
    }
    return { host, meeting: listedMeeting };
  });
  return listedGroups.flatMap(({ host }) => hydratedEntries.filter((entry) => entry.host.id === host.id).map((entry) => normalizeZoomMeeting(entry.meeting, host.display_name || `${host.first_name ?? ""} ${host.last_name ?? ""}`.trim() || host.email || "Unknown Zoom host", providerAccountKey)));
}

export async function GET(request: Request) {
  let stage: ImportStage = "user_authorization";
  let context: { hostIndex?: number } = {};
  try {
    const user = await importUser(request);
    stage = "database_initialization";
    const db = getDb();
    stage = "zoom_oauth_token_acquisition";
    const providerKeys = [ZOOM_ACCOUNT_1, ZOOM_ACCOUNT_2] as const;
    const providerResults = await Promise.allSettled(providerKeys.map((key) => loadProviderAccount(key)));
    context = {};
    stage = "query_zoom_class_mappings";
    const [mappings, classes, teachers] = await Promise.all([
      db.prepare(`SELECT m.*,c.name AS class_name,c.weekly_day,c.start_time,c.end_time FROM zoom_class_mappings m LEFT JOIN classes c ON c.id=m.class_id`).all<Row>(),
      user.role === "MAIN_ADMIN"
        ? db.prepare("SELECT id,name,teacher_id,weekly_day,start_date,start_time,end_time,platform_type FROM classes WHERE status='ACTIVE' ORDER BY name").all<Row>()
        : db.prepare(`SELECT DISTINCT c.id,c.name,c.teacher_id,c.weekly_day,c.start_date,c.start_time,c.end_time,c.platform_type FROM classes c
            LEFT JOIN class_teachers ct ON ct.class_id=c.id LEFT JOIN class_weekly_slots ws ON ws.class_id=c.id
            LEFT JOIN class_slot_teachers st ON st.slot_id=ws.id
            WHERE c.status='ACTIVE' AND (c.teacher_id=? OR ct.teacher_id=? OR st.teacher_id=?) ORDER BY c.name`).bind(user.teacherId,user.teacherId,user.teacherId).all<Row>(),
      db.prepare("SELECT id,english_name FROM teachers WHERE status='ACTIVE' ORDER BY english_name").all<Row>(),
    ]);
    stage = "meeting_normalization";
    const mappingByMeeting = new Map(mappings.results.map((row) => [`${String(row.provider_account_key)}:${String(row.zoom_meeting_id)}`, row]));
    const normalizedRows = providerResults.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    const meetings = groupZoomImportCandidates(normalizedRows.map((normalized) => {
      const mapping = mappingByMeeting.get(`${normalized.providerAccountKey}:${normalized.meetingId}`);
      const linkedClass = mapping?.class_id ? classes.results.find((row) => row.id === mapping.class_id) : null;
      const maySeeLinkedClass = user.role === "MAIN_ADMIN" || Boolean(linkedClass);
      return { ...normalized, providerAccountLabel: zoomProviderAccountLabel(normalized.providerAccountKey), disposition: mapping?.disposition ?? "UNLINKED", classId: maySeeLinkedClass ? mapping?.class_id ?? null : null, className: maySeeLinkedClass ? mapping?.class_name ?? null : mapping?.class_id ? "Linked BrightPath Class" : null, reconciliationState: linkedClass && !schedulesMatch(normalized, linkedClass) ? "SCHEDULE_MISMATCH" : mapping?.reconciliation_state ?? (normalized.supported ? "MATCHED" : "UNSUPPORTED_RECURRENCE") };
    }));
    const accounts = providerKeys.map((key, index) => ({ providerAccountKey: key, label: zoomProviderAccountLabel(key), status: providerResults[index].status === "fulfilled" ? "LOADED" : "ERROR", candidateCount: meetings.filter((meeting) => meeting.providerAccountKey === key && meeting.disposition !== "IGNORED" && meeting.supported).length, ...(providerResults[index].status === "rejected" ? { error: "Unable to load provider meetings." } : {}) }));
    return Response.json({ meetings, accounts, classes: classes.results, teachers: teachers.results, permissions: { canIgnore: user.role === "MAIN_ADMIN", canLink: true, canCreate: true }, partial: accounts.some((account) => account.status === "ERROR") }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    logGetFailure(stage, error, context);
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await importUser(request);
    const body = await request.json() as Row;
    const action = clean(body.action), meetingId = clean(body.meetingId), hostId = clean(body.hostId), topic = clean(body.topic);
    const providerAccountKey = providerAccount(body.providerAccountKey);
    if (!meetingId || !providerAccountKey) return Response.json({ error: "Zoom provider identity is required." }, { status: 400 });
    const db = getDb();
    const existing = await db.prepare("SELECT disposition,class_id FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? LIMIT 1").bind(providerAccountKey, meetingId).first<Row>();
    if (existing) {
      const maySeeLinkedClass = !existing.class_id || await canManageClass(db,user,String(existing.class_id));
      return Response.json({ ok: true, unchanged: true, disposition: existing.disposition, classId: maySeeLinkedClass ? existing.class_id ?? null : null, message: existing.disposition === "LINKED" ? "Already imported" : "Already ignored" });
    }
    if (action === "ignore") {
      if (user.role !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can ignore an organization Zoom meeting." }, { status: 403 });
      await db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,'IGNORED','MATCHED',?)").bind(providerAccountKey, meetingId, hostId || null, topic || null, user.id).run();
      return Response.json({ ok: true, disposition: "IGNORED" });
    }
    if (action === "link") {
      const classId = clean(body.classId);
      if (!(await canManageClass(db, user, classId))) return Response.json({ error: "Class not found or access denied." }, { status: 403 });
      const classRow = await db.prepare("SELECT id,teacher_id,weekly_day,start_date,start_time,end_time,platform_type FROM classes WHERE id=? AND status='ACTIVE' LIMIT 1").bind(classId).first<Row>();
      if (!classRow) return Response.json({ error: "Select an active Class." }, { status: 400 });
      const classMapping = await db.prepare("SELECT provider_account_key,zoom_meeting_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' LIMIT 1").bind(classId).first<Row>();
      if (classMapping) return Response.json({ error: "This BrightPath Class already has a Zoom meeting." }, { status: 409 });
      const token = await getZoomAccessToken(providerAccountKey);
      const normalized = normalizeZoomMeeting((await getZoomMeeting(providerAccountKey, token, Number(meetingId))).data, undefined, providerAccountKey);
      if (!normalized.supported) return Response.json({ error: "This Zoom recurrence does not have a supported weekly schedule." }, { status: 400 });
      const currentSlots = await db.prepare("SELECT id,weekday,start_date,start_time,end_time FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE'").bind(classId).all<Row>();
      const statements = [];
      const linkedSlotIds: string[] = [];
      for (const schedule of normalized.weeklySchedules) {
        // A BrightPath start date is a calendar date. It remains authoritative
        // even if provider recurrence metadata contains a contradictory day.
        const derivedWeekday = weekdayFromCalendarDate(schedule.startDate);
        const match = currentSlots.results.find((slot) => Number(slot.weekday) === derivedWeekday && String(slot.start_time).slice(0, 5) === schedule.startTime);
        if (match) {
          linkedSlotIds.push(String(match.id));
          statements.push(db.prepare("UPDATE class_weekly_slots SET weekday=?,start_date=?,end_time=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=?").bind(derivedWeekday,schedule.startDate,schedule.endTime,match.id,classId));
          continue;
        }
        const slotId = crypto.randomUUID();
        linkedSlotIds.push(slotId);
        statements.push(db.prepare("INSERT INTO class_weekly_slots (id,class_id,weekday,start_date,start_time,end_time,platform_type,status) VALUES (?,?,?,?,?,?,'ZOOM','ACTIVE')").bind(slotId,classId,derivedWeekday,schedule.startDate,schedule.startTime,schedule.endTime));
        if (classRow.teacher_id) statements.push(db.prepare("INSERT INTO class_slot_teachers (slot_id,teacher_id) VALUES (?,?) ON CONFLICT(slot_id,teacher_id) DO NOTHING").bind(slotId,classRow.teacher_id));
      }
      statements.push(db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)").bind(providerAccountKey, meetingId, classId, linkedSlotIds[0] ?? null, hostId || null, topic || null, user.id));
      await db.batch(statements);
      return Response.json({ ok: true, disposition: "LINKED", classId, linkedSlotIds, addedSchedules: statements.length - 1 });
    }
    return Response.json({ error: "Unsupported import action." }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: 500 });
  }
}
