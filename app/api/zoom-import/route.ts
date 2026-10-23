import { env } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import { getZoomAccessToken, getZoomMeeting, listZoomMeetings, listZoomUsers, ZOOM_ACCOUNT_1, ZOOM_ACCOUNT_2, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { groupZoomImportCandidates, normalizeZoomMeeting, schedulesMatch, zoomImportOwnershipSelect, zoomImportDisposition, zoomImportMutationId } from "@/lib/zoom-import.mjs";
import { mapWithConcurrency } from "@/lib/bounded-concurrency.mjs";
import { zoomProviderAccountLabel } from "@/lib/zoom-provider-accounts.mjs";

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
  if (user.role !== "MAIN_ADMIN" && (user.role !== "TEACHER" || !user.teacherId)) throw new Response(JSON.stringify({ error: "Zoom Import requires an active Teacher or Main Admin account." }), { status: 403, headers: { "content-type": "application/json" } });
  if (user.role === "TEACHER") {
    const teacher = await getDb().prepare("SELECT zoom_scheduling_enabled FROM teachers WHERE id=? AND status='ACTIVE' LIMIT 1").bind(user.teacherId).first<Row>();
    if (!teacher || Number(teacher.zoom_scheduling_enabled) !== 1) throw new Response(JSON.stringify({ error: "Zoom Schedule access denied." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return user;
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
    const normalizedRows = providerResults.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    const defaultIds = [...new Set(normalizedRows.map((row) => zoomImportMutationId(row.providerAccountKey, row.meetingId)))];
    const [mappings, classes, occupiedIds] = await Promise.all([
      db.prepare(zoomImportOwnershipSelect).all<Row>(),
      db.prepare(`SELECT c.id,c.name,c.teacher_id,c.weekly_day,c.start_date,c.start_time,c.end_time,c.platform_type FROM classes c
        WHERE c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (
          SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR EXISTS (
          SELECT 1 FROM class_weekly_slots ws JOIN class_slot_teachers st ON st.slot_id=ws.id WHERE ws.class_id=c.id AND st.teacher_id=?)) ORDER BY c.name`)
        .bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Row>(),
      defaultIds.length ? db.prepare(`SELECT id FROM classes WHERE id IN (${defaultIds.map(() => "?").join(",")})`).bind(...defaultIds).all<Row>() : Promise.resolve({results: []}),
    ]);
    stage = "meeting_normalization";
    const mappingByMeeting = new Map(mappings.results.map((row) => [`${String(row.provider_account_key)}:${String(row.zoom_meeting_id)}`, row]));
    const occupied = new Set(occupiedIds.results.map((row) => String(row.id)));
    const meetings = groupZoomImportCandidates(normalizedRows.map((normalized) => {
      const mapping = mappingByMeeting.get(`${normalized.providerAccountKey}:${normalized.meetingId}`);
      // A released meeting may retain its original deterministic Class as history.
      // Only that collision needs a fresh review ID; retries retain the saved draft.
      const importMutationId = !mapping && occupied.has(zoomImportMutationId(normalized.providerAccountKey, normalized.meetingId)) ? crypto.randomUUID() : undefined;
      const disposition = zoomImportDisposition(mapping);
      const verified = disposition === "LINKED";
      const linkedClass = verified && mapping?.class_id ? classes.results.find((row) => row.id === mapping.class_id) : null;
      const maySeeLinkedClass = user.role === "MAIN_ADMIN" || Boolean(linkedClass);
      return { ...normalized, ...(importMutationId ? {importMutationId} : {}), providerAccountLabel: zoomProviderAccountLabel(normalized.providerAccountKey), disposition, classId: verified && maySeeLinkedClass ? mapping?.class_id ?? null : null, className: verified ? maySeeLinkedClass ? mapping?.class_name ?? null : "Linked BrightPath Class" : null, reconciliationState: disposition === "REVIEW_REQUIRED" ? "MAPPING_REVIEW_REQUIRED" : linkedClass && !schedulesMatch(normalized, linkedClass) ? "SCHEDULE_MISMATCH" : mapping?.reconciliation_state ?? (normalized.supported ? "MATCHED" : "UNSUPPORTED_RECURRENCE") };
    }));
    const accounts = providerKeys.map((key, index) => ({ providerAccountKey: key, label: zoomProviderAccountLabel(key), status: providerResults[index].status === "fulfilled" ? "LOADED" : "ERROR", candidateCount: meetings.filter((meeting) => meeting.providerAccountKey === key && meeting.disposition !== "IGNORED" && meeting.supported).length, ...(providerResults[index].status === "rejected" ? { error: "Unable to load provider meetings." } : {}) }));
    return Response.json({ meetings, accounts, partial: accounts.some((account) => account.status === "ERROR") }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    logGetFailure(stage, error, context);
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await importUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can ignore Zoom meetings." }, { status: 403 });
    const body = await request.json() as Row;
    const action = clean(body.action), meetingId = clean(body.meetingId), hostId = clean(body.hostId), topic = clean(body.topic);
    const providerAccountKey = providerAccount(body.providerAccountKey);
    if (!meetingId || !providerAccountKey) return Response.json({ error: "Zoom provider identity is required." }, { status: 400 });
    const db = getDb();
    const existing = await db.prepare(`${zoomImportOwnershipSelect} WHERE m.provider_account_key=? AND m.zoom_meeting_id=? LIMIT 1`).bind(providerAccountKey, meetingId).first<Row>();
    if (existing) {
      const disposition = zoomImportDisposition(existing);
      return Response.json({ ok: true, unchanged: true, disposition, classId: disposition === "LINKED" && user.role === "MAIN_ADMIN" ? existing.class_id : null, message: disposition === "REVIEW_REQUIRED" ? "Meeting mapping needs review" : disposition === "LINKED" ? "Already imported" : "Already ignored" });
    }
    if (action === "ignore") {
      await db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,'IGNORED','MATCHED',?)").bind(providerAccountKey, meetingId, hostId || null, topic || null, user.id).run();
      return Response.json({ ok: true, disposition: "IGNORED" });
    }
    return Response.json({ error: "Unsupported import action." }, { status: 400 });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: 500 });
  }
}
