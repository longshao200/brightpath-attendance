import { updateScopes, sharedStudentChanges } from "@/lib/teacher-update-scopes.mjs";
export { updateScopes } from "@/lib/teacher-update-scopes.mjs";
import type { ApplicationDatabase } from "@/lib/database";
import type { UpdateScope } from "@/lib/teacher-updates-object";

type Body = Record<string, unknown>;
type Channel = { getByName(name: string): { notify(scopes: UpdateScope[], committedAt: number, mutationId?: string): Promise<void>; fetch(request: Request): Promise<Response> } };
export type UpdatesEnvironment = { TEACHER_UPDATES?: Channel };
function id(value: unknown) { return typeof value === "string" && value.length <= 200 ? value.trim() : ""; }
async function classIds(db: ApplicationDatabase, body: Body, result: Body = {}, zoom = false) {
  const ids = new Set([id(body.classId), id(body.targetClassId), id(result.classId), id((result.class as Body | undefined)?.id)].filter(Boolean));
  const lookups = [];
  if (id(body.sessionId)) lookups.push(db.prepare("SELECT class_id FROM attendance_sessions WHERE id=?").bind(id(body.sessionId)));
  if (id(body.occurrenceId) || id(result.lessonId)) lookups.push(db.prepare("SELECT class_id FROM lesson_instances WHERE id=?").bind(id(body.occurrenceId) || id(result.lessonId)));
  if (id(body.bookingId) || (zoom && id(result.id))) lookups.push(db.prepare("SELECT class_id FROM zoom_booking_requests WHERE id=?").bind(id(body.bookingId) || id(result.id)));
  const lookup = lookups.length ? await db.batch(lookups) : [];
  for (const row of lookup.flatMap(item => item.results)) ids.add(String(row.class_id));
  return [...ids].sort();
}
async function accounts(db: ApplicationDatabase, classes: string[], all: boolean, candidates: string[] = [], postgres = false) {
  const predicate = all ? "1=1" : classes.length ? `a.role='MAIN_ADMIN' OR a.teacher_id IN (SELECT teacher_id FROM classes WHERE id IN (${classes.map(() => "?").join(",")}) UNION SELECT teacher_id FROM class_teachers WHERE class_id IN (${classes.map(() => "?").join(",")}))` : "a.role='MAIN_ADMIN'";
  const candidateSql = candidates.length && !all ? ` OR a.teacher_id IN (${postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)"})` : "";
  const rows = await db.prepare(`SELECT a.id FROM accounts a LEFT JOIN teachers t ON t.id=a.teacher_id WHERE a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR (a.role='TEACHER' AND t.status='ACTIVE')) AND (${predicate}${candidateSql})`).bind(...(all ? [] : [...classes, ...classes]), ...(candidateSql ? [JSON.stringify(candidates)] : [])).all();
  return rows.results.map(row => String(row.id));
}
export async function captureUpdateRecipients(db: ApplicationDatabase, path: string, body: Body, postgres = false, actorAccountId = "") {
  const changed = updateScopes(path, body.action);
  if (!changed.length) return null;
  const knownClasses = await classIds(db, body, {}, path === "/api/zoom-schedule");
  // New Class IDs are server-generated. Proposed team members are validated by
  // the existing write path before its successful atomic Class/team commit.
  const candidates = [...new Set([id(body.teacherId), ...(Array.isArray(body.teacherIds) ? body.teacherIds.slice(0,200).map(id) : [])].filter(Boolean))];
  return { changed, knownClasses, candidates, postgres, actorAccountId, before: await accounts(db, knownClasses, sharedStudentChanges(body.action), candidates, postgres), all: sharedStudentChanges(body.action), zoom: path === "/api/zoom-schedule" };
}
export async function publishCommittedUpdate(db: ApplicationDatabase, env: UpdatesEnvironment, capture: Awaited<ReturnType<typeof captureUpdateRecipients>>, body: Body, result: Body, committedAt: number, mutationId?: string) {
  if (!env.TEACHER_UPDATES || !capture || result.ok !== true || result.error || result.unchanged || (body.action === "start_session" && result.existing)) return;
  const recipients = new Set([...(capture.actorAccountId ? [capture.actorAccountId] : []), ...capture.before, ...await accounts(db, [...new Set([...capture.knownClasses, ...await classIds(db, { classId: body.classId, targetClassId: body.targetClassId }, result, capture.zoom)])], capture.all, capture.candidates, capture.postgres)]);
  // Recipient IDs stay server-side. No Class/Student/session identifiers, names,
  // notes, roster, QR token or provider credentials enter the channel payload.
  const outcomes = await Promise.allSettled([...recipients].map(account => env.TEACHER_UPDATES!.getByName(account).notify(capture.changed, committedAt, account === capture.actorAccountId ? mutationId : undefined)));
  const failed = outcomes.filter(item => item.status === "rejected").length;
  console.info("brightpath_update_publication", { recipients: recipients.size, failed, publication_ms: Date.now() - committedAt });
  return { failed };
}
