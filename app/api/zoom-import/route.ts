import { env } from "cloudflare:workers";
import { currentSessionHash, getDb, requireUser } from "@/lib/server-auth";
import { getZoomAccessToken, getZoomMeeting, listZoomMeetings, listZoomUsers, resolveZoomMeetingHost, ZOOM_ACCOUNT_1, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { groupZoomImportCandidates, normalizeZoomMeeting, schedulesMatch, zoomImportOwnershipSelect, zoomImportDisposition, zoomImportMutationId } from "@/lib/zoom-import.mjs";
import { mapWithConcurrency } from "@/lib/bounded-concurrency.mjs";
import { isZoomProviderAccountKey, isZoomProviderAccountSelectable, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, zoomProviderAccountLabel, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";

type Row = Record<string, unknown>;
type ImportStage = "user_authorization" | "database_initialization" | "zoom_oauth_token_acquisition" | "list_zoom_users" | "list_zoom_meetings" | "get_zoom_meeting_details" | "query_zoom_class_mappings" | "query_classes" | "query_teachers" | "meeting_normalization";
const ZOOM_REQUEST_CONCURRENCY = 5;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const providerAccount = (value: unknown): ZoomProviderAccountKey | null => isZoomProviderAccountKey(value) && isZoomProviderAccountSelectable(value) ? value : null;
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
  const started = Date.now();
  const durations = { token: 0, host: 0, list: 0, details: 0, normalize: 0 };
  const metrics = { pages: 0, listedRows: 0, eligibleRows: 0, detailRequests: 0, detailFailures: 0 };
  let phase: keyof typeof durations = "token";
  let phaseStart = started;
  let completed = false;
  function advance(next: keyof typeof durations) {
    const now = Date.now();
    durations[phase] = now - phaseStart;
    phaseStart = now;
    phase = next;
  }
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    advance("host");
    const { host } = await resolveZoomMeetingHost(providerAccountKey, token);
    advance("list");
    const meetings: Awaited<ReturnType<typeof listZoomMeetings>>["data"]["meetings"] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = (await listZoomMeetings(providerAccountKey, token, host.id, pageToken)).data;
      metrics.pages++;
      metrics.listedRows += page.meetings.length;
      meetings.push(...page.meetings);
      pageToken = page.nextPageToken;
      if (pageToken && seenPageTokens.has(pageToken)) throw new Error("zoom_import_meeting_pagination_repeated");
      if (pageToken) seenPageTokens.add(pageToken);
    } while (pageToken);
    const listedEntries = meetings.map((meeting) => ({ host, hostIndex: 0, meeting }));
    // One account per loader invocation. Share in-flight reads across pages,
    // never the listed rows (each row is its own fallback on provider failure).
    async function readDetail(parentMeetingId: string) {
      try {
        const detailedMeeting = (await getZoomMeeting(providerAccountKey, token, Number(parentMeetingId))).data;
        if (String(detailedMeeting.id) !== parentMeetingId || detailedMeeting.host_id !== host.id) return null;
        logRecurrenceShape("detail", detailedMeeting as unknown as Row);
        return detailedMeeting;
      } catch (error) {
        metrics.detailFailures++;
        logGetFailure("get_zoom_meeting_details", error, { hostIndex: 0 });
        return undefined;
      }
    }
    const details = new Map<string, ReturnType<typeof readDetail>>();
    advance("details");
    const hydratedEntries = await mapWithConcurrency(listedEntries, ZOOM_REQUEST_CONCURRENCY, async ({ host, meeting: listedMeeting }) => {
      logRecurrenceShape("list", listedMeeting as unknown as Row);
      const listed = listedMeeting as unknown as Row;
      const parentMeetingId = listed.parent_meeting_id ?? listed.recurring_meeting_id ?? listed.id;
      if (listedMeeting.type === 8 && Number.isSafeInteger(Number(parentMeetingId))) {
        metrics.eligibleRows++;
        const id = String(parentMeetingId);
        let pending = details.get(id);
        if (!pending) {
          metrics.detailRequests++;
          pending = readDetail(id);
          details.set(id, pending);
        }
        const detailedMeeting = await pending;
        if (detailedMeeting === null) return null;
        if (detailedMeeting) {
          return { host, meeting: detailedMeeting };
        }
      }
      return { host, meeting: listedMeeting };
    });
    advance("normalize");
    const rows = hydratedEntries.flatMap((entry) => {
      if (!entry) return [];
      const { host, meeting } = entry;
      if (!host.id || meeting.host_id !== host.id) return [];
      const hostName = host.display_name || `${host.first_name ?? ""} ${host.last_name ?? ""}`.trim() || host.email || "Unknown Zoom host";
      return [normalizeZoomMeeting(meeting, hostName, providerAccountKey)];
    });
    completed = true;
    return rows;
  } finally {
    if (typeof env !== "undefined" && (env as unknown as { ENVIRONMENT?: string }).ENVIRONMENT === "staging") {
      const end = Date.now();
      durations[phase] = end - phaseStart;
      console.info("zoom_import_detail_summary", {
        providerAccountKey, ...metrics, avoidedRequests: metrics.eligibleRows - metrics.detailRequests,
        status: completed ? "LOADED" : "ERROR", failedStage: completed ? undefined : phase,
        tokenMs: durations.token, hostMs: durations.host, listMs: durations.list,
        durationMs: durations.details, detailMs: durations.details, normalizationMs: durations.normalize,
        totalMs: end - started,
      });
    }
  }
}

// Temporary fixture-only GET diagnostic. Never route this through import
// normalization (which intentionally omits provider occurrence identities).
async function qaOccurrenceDiagnostic(request: Request) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
  const url = new URL(request.url);
  const runtime = env as { ENVIRONMENT?: string; ZOOM_OCCURRENCE_QA_ENABLED?: string; ZOOM_OCCURRENCE_QA_EXPIRES_AT?: string };
  const expiry = runtime.ZOOM_OCCURRENCE_QA_EXPIRES_AT ?? "";
  const expiresAt = Date.parse(expiry);
  if (runtime.ENVIRONMENT !== "staging" || runtime.ZOOM_OCCURRENCE_QA_ENABLED !== "true"
    || url.origin !== "https://brightpath-attendance-staging.shaolongho22214.workers.dev"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expiry)
    || !Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== expiry.replace(/Z$/, ".000Z")
    || expiresAt <= Date.now() || expiresAt - Date.now() > 86_400_000) return json({ error: "Not found." }, 404);
  if (url.searchParams.get("qa") !== "BP-QA-PATCH-A1" || [...url.searchParams.keys()].some(key => key !== "qa")
    || url.searchParams.getAll("qa").length !== 1) return json({ error: "Invalid QA selector." }, 400);
  if ((request.headers.has("origin") && request.headers.get("origin") !== url.origin)
    || request.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Same-origin request required." }, 403);
  try {
    const user = await requireUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN" || user.viewingAsTeacher) return json({ error: "Main Admin actor access required." }, 403);
    const sessionHash = await currentSessionHash(request);
    if (!sessionHash) return json({ error: "Please sign in." }, 401);
    const token = await getZoomAccessToken(ZOOM_ACCOUNT_1);
    // A detailed GET failure is terminal here: no list-data fallback.
    const response = await getZoomMeeting(ZOOM_ACCOUNT_1, token, 83465877569);
    const meeting = response.data;
    const invalid = () => json({ error: "The dedicated QA meeting metadata could not be verified.", code: "QA_METADATA_UNVERIFIED" }, 502);
    const identifier = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    const instant = (value: unknown): value is string => typeof value === "string" && value.length <= 40
      && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
    const recurrence = meeting.recurrence;
    if (response.status !== 200 || String(meeting.id) !== "83465877569" || meeting.topic !== "BP-QA-PATCH-A1" || meeting.type !== 8
      || !identifier(meeting.host_id) || meeting.timezone !== "Asia/Kuala_Lumpur" || meeting.duration !== 30
      || !recurrence || recurrence.type !== 2 || recurrence.repeat_interval !== 1 || recurrence.weekly_days !== "3"
      || (recurrence.end_date_time !== undefined && !instant(recurrence.end_date_time))
      || (recurrence.end_times !== undefined && (!Number.isInteger(recurrence.end_times) || recurrence.end_times < 0))
      || !Array.isArray(meeting.occurrences) || !meeting.occurrences.length || meeting.occurrences.length > 2000) return invalid();
    const seen = new Set<string>();
    const occurrences = [];
    for (const row of meeting.occurrences) {
      if (!identifier(row.occurrence_id) || seen.has(row.occurrence_id) || !instant(row.start_time)
        || !Number.isInteger(row.duration) || Number(row.duration) < 1 || Number(row.duration) > 1440
        || !["available", "deleted"].includes(String(row.status))) return invalid();
      seen.add(row.occurrence_id);
      occurrences.push({ occurrenceId: row.occurrence_id, startTime: new Date(row.start_time).toISOString(), duration: row.duration, status: row.status });
    }
    const target = occurrences.filter(row => Date.parse(row.startTime) === Date.parse("2026-11-03T02:00:00Z") && row.status === "available");
    if (target.length !== 1 || target[0].duration !== 30) return invalid();
    const users = (await listZoomUsers(ZOOM_ACCOUNT_1, token)).data.users;
    const hosts = users.filter(host => host.id === meeting.host_id
      && (host.display_name || `${host.first_name ?? ""} ${host.last_name ?? ""}`.trim()) === "Online Zoom Tuition");
    if (hosts.length !== 1) return invalid();
    if (typeof meeting.join_url !== "string" || meeting.join_url.length > 4096) return invalid();
    let joinUrl: URL;
    try { joinUrl = new URL(meeting.join_url); } catch { return invalid(); }
    if (joinUrl.protocol !== "https:" || joinUrl.username || joinUrl.password
      || !["zoom.us", "zoom.com"].some(host => joinUrl.hostname === host || joinUrl.hostname.endsWith(`.${host}`))) return invalid();
    // Session-bound HMAC permits equality checks without publishing a hash that
    // could be brute-forced against a short meeting passcode. No raw link/key is saved.
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(sessionHash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(meeting.join_url));
    const fingerprint = [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return json({
      diagnostic: "BP-QA-PATCH-A1", observedAt: new Date().toISOString(), expiresAt: expiry,
      providerAccountKey: ZOOM_ACCOUNT_1, meetingId: "83465877569", topic: "BP-QA-PATCH-A1", meetingType: 8,
      hostId: meeting.host_id, hostName: "Online Zoom Tuition", hostMembershipVerified: true,
      timezone: meeting.timezone, recurrence: { type: 2, repeatInterval: 1, weeklyDays: "3", endDateTime: recurrence.end_date_time ?? null, endTimes: recurrence.end_times ?? null },
      targetOccurrenceId: target[0].occurrenceId, occurrences,
      joinLink: { present: true, fingerprint, comparisonScope: "CURRENT_ADMIN_SESSION" },
      providerHttpStatus: response.status,
      // This is an identity diagnostic, not authorization to mutate or proof
      // that external calendars or historic business references are absent.
      mutationReadiness: "NOT_EVALUATED", grantedScopes: "NOT_VERIFIED",
    });
  } catch (error) {
    if (error instanceof Response) return json({ error: error.status === 401 ? "Please sign in." : "Access denied." }, error.status === 401 ? 401 : 403);
    return json({ error: "The QA provider read could not be completed.", code: "QA_PROVIDER_READ_FAILED",
      ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}) }, 502);
  }
}

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.has("qa")) return qaOccurrenceDiagnostic(request);
  const requestStart = Date.now();
  let stage: ImportStage = "user_authorization";
  let context: { hostIndex?: number } = {};
  try {
    const user = await importUser(request);
    stage = "database_initialization";
    const db = getDb();
    stage = "zoom_oauth_token_acquisition";
    // Optional ?account= loads one provider account so the panel can render each
    // account as soon as it is ready. Without it every selectable account loads.
    const requestedAccount = new URL(request.url).searchParams.get("account");
    if (requestedAccount !== null && !providerAccount(requestedAccount)) return Response.json({ error: "Unknown Zoom account." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    const providerKeys = requestedAccount !== null ? [requestedAccount as ZoomProviderAccountKey] : ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ key }) => key);
    const providerStart = Date.now();
    const providerResults = await Promise.allSettled(providerKeys.map((key) => loadProviderAccount(key)));
    const providerEnd = Date.now();
    context = {};
    stage = "query_zoom_class_mappings";
    const normalizedRows = providerResults.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    const defaultIds = [...new Set(normalizedRows.map((row) => zoomImportMutationId(row.providerAccountKey, row.meetingId)))];
    const dbStart = Date.now();
    const [mappings, classes, occupiedIds] = await Promise.all([
      db.prepare(zoomImportOwnershipSelect).all<Row>(),
      db.prepare(`SELECT c.id,c.name,c.teacher_id,c.weekly_day,c.start_date,c.start_time,c.end_time,c.platform_type FROM classes c
        WHERE c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS (
          SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR EXISTS (
          SELECT 1 FROM class_weekly_slots ws JOIN class_slot_teachers st ON st.slot_id=ws.id WHERE ws.class_id=c.id AND st.teacher_id=?)) ORDER BY c.name`)
        .bind(user.role,user.teacherId,user.teacherId,user.teacherId).all<Row>(),
      defaultIds.length ? db.prepare(`SELECT id FROM classes WHERE id IN (${defaultIds.map(() => "?").join(",")})`).bind(...defaultIds).all<Row>() : Promise.resolve({results: []}),
    ]);
    const dbEnd = Date.now();
    stage = "meeting_normalization";
    const mappingByMeeting = new Map(mappings.results.map((row) => [`${String(row.provider_account_key)}:${String(row.zoom_meeting_id)}`, row]));
    const occupied = new Set(occupiedIds.results.map((row) => String(row.id)));
    const meetings = groupZoomImportCandidates(normalizedRows.map((normalized) => {
      const mapping = mappingByMeeting.get(`${normalized.providerAccountKey}:${normalized.meetingId}`);
      // A released meeting may retain its original deterministic Class as history.
      // Only that collision needs a fresh review ID; retries retain the saved draft.
      const importMutationId = zoomImportDisposition(mapping) === "UNLINKED" && occupied.has(zoomImportMutationId(normalized.providerAccountKey, normalized.meetingId)) ? crypto.randomUUID() : undefined;
      const disposition = zoomAccountRequiresHostIdentity(normalized.providerAccountKey) && mapping?.zoom_host_id !== normalized.hostId && zoomImportDisposition(mapping) === "LINKED"
        ? "REVIEW_REQUIRED" : zoomImportDisposition(mapping);
      const verified = disposition === "LINKED";
      const linkedClass = verified && mapping?.class_id ? classes.results.find((row) => row.id === mapping.class_id) : null;
      const maySeeLinkedClass = user.role === "MAIN_ADMIN" || Boolean(linkedClass);
      return { ...normalized, ...(importMutationId ? {importMutationId} : {}), providerAccountLabel: zoomProviderAccountLabel(normalized.providerAccountKey), disposition, classId: verified && maySeeLinkedClass ? mapping?.class_id ?? null : null, className: verified ? maySeeLinkedClass ? mapping?.class_name ?? null : "Linked BrightPath Class" : null, reconciliationState: disposition === "REVIEW_REQUIRED" ? "MAPPING_REVIEW_REQUIRED" : linkedClass && !schedulesMatch(normalized, linkedClass) ? "SCHEDULE_MISMATCH" : mapping?.reconciliation_state ?? (normalized.supported ? "MATCHED" : "UNSUPPORTED_RECURRENCE") };
    }));
    const accounts = providerKeys.map((key, index) => ({ providerAccountKey: key, label: zoomProviderAccountLabel(key), status: providerResults[index].status === "fulfilled" ? "LOADED" : "ERROR", candidateCount: meetings.filter((meeting) => meeting.providerAccountKey === key && meeting.disposition !== "IGNORED" && meeting.supported).length, ...(providerResults[index].status === "rejected" ? { error: "Unable to load provider meetings." } : {}) }));
    if (typeof env !== "undefined" && (env as unknown as { ENVIRONMENT?: string }).ENVIRONMENT === "staging") {
      const end = Date.now();
      console.info("zoom_import_request_summary", {
        providersMs: providerEnd - providerStart, databaseMs: dbEnd - dbStart,
        matchingMs: end - dbEnd, totalMs: end - requestStart,
        accounts: accounts.length, failedAccounts: accounts.filter(account => account.status === "ERROR").length,
      });
    }
    return Response.json({ meetings, accounts, partial: accounts.some((account) => account.status === "ERROR") }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    logGetFailure(stage, error, context);
    if (error instanceof Response) return error;
    return Response.json(safeError(error), { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}

export async function POST(request: Request) {
  if (new URL(request.url).searchParams.has("qa")) return Response.json({ error: "The QA diagnostic only supports GET." }, { status: 405, headers: { "Allow": "GET", "Cache-Control": "private, no-store" } });
  try {
    const user = await importUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can ignore Zoom meetings." }, { status: 403 });
    const body = await request.json() as Row;
    const action = clean(body.action), meetingId = clean(body.meetingId), hostId = clean(body.hostId), topic = clean(body.topic);
    const providerAccountKey = providerAccount(body.providerAccountKey);
    if (!meetingId || !providerAccountKey || (zoomAccountRequiresHostIdentity(providerAccountKey) && !hostId)) return Response.json({ error: "Zoom provider identity is required." }, { status: 400 });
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
