import { isZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import type { ApplicationDatabase } from '@/lib/database';
import { unchangedZoomReturn, captureZoomOccurrence, runZoomOccurrenceV3, zoomOccurrenceRows, ZoomV3Blocked } from '@/lib/zoom-occurrence-v3.mjs';
import { currentMalaysiaDate } from '@/lib/regular-lesson-dates.mjs';
import { getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, updateZoomMeeting, type ZoomProviderAccountKey } from '@/lib/zoom-api';
import { lock as lockZoomV3Series, lockKey as zoomV3SeriesLockKey, zoomV3ExtraTimeBusy, zoomV3Schedule } from '@/lib/zoom-lifecycle-v3';
import { upperPendingStatement } from '@/lib/zoom-occurrence-overrides';
import { validateZoomBookingInput } from '@/lib/zoom-scheduling.mjs';

type Row = Record<string, unknown>;
type Series = { slotId: string | null; account: ZoomProviderAccountKey; meetingId: string; hostId: string };
// A one-off (type 2) meeting is one whole lesson: it has no occurrence ID, so its occurrenceId is ''.
type Resource = Series & { occurrenceId: string; joinUrl: string; meetingType?: 2 };
type Schedule = ReturnType<typeof zoomV3Schedule>;
type Approval = { series: Series; classId: unknown; teacherId: unknown; target: Schedule; lessonId?: string; futureLoan?: boolean; spare?: boolean };
type Loan = {
  status: 'BORROWING' | 'ON_LOAN' | 'RESTORING' | 'RESTORED' | 'RETURNED_EARLY' | 'NEEDS_REVIEW';
  pointer: string | null; takenAt: number; teacher: unknown; classId: string;
  restore?: ReturnMove; retryBaseline?: ReturnMove; attempt?: number; retryAt?: number; early?: boolean; warning?: string;
};
type ReturnMove = {
  kind: 'EXTRA_RESTORE'; resource: Resource; before: Schedule; after: Schedule;
  phase: 'PREPARED' | 'MUTATING' | 'VERIFIED'; verifiedOccurrenceId?: string;
};
type Receipt = {
  // One more lesson on the series (action ZOOM_EXTRA_ADDED): no Regular is lent, and Zoom follows the timetable.
  added?: true;
  loan?: Loan;
  parent?: { topic?: string; timezone?: string; recurrence?: unknown };
  key: string; kind: 'EXTRA'; phase: 'PREPARED' | 'MUTATING' | 'VERIFIED' | 'PUBLISHED';
  bookingId: string; sourceId: string; lessonId: string; resource: Resource;
  before: Schedule; after: Schedule; verifiedOccurrenceId?: string;
};
const approvalKey = (id: unknown) => `zoom-extra-approval:${String(id)}`;
const receiptKey = (id: unknown) => `zoom-extra-move:${String(id)}`;
const claimKey = (id: unknown) => `zoom-extra-source:${String(id)}`;
const occurrenceClaimKey = (resource: Resource) =>
  `zoom-extra-occurrence:${resource.account}:${resource.meetingId}:${resource.occurrenceId}`;
const blocked = (message: string): never => { throw new ZoomV3Blocked(message); };
const hasVerifiedOccurrence = (resource: Resource, id: unknown) =>
  typeof id === 'string' && (resource.meetingType === 2 ? id === '' : id !== '');
const noSource = 'No future Regular can be lent and no completed Regular has an exact available Zoom occurrence. Create a Zoom meeting for this Extra manually.';
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const activeApproval = "status='BOOKED' AND lesson_type='EXTRA' AND provider_meeting_kind='RECURRING' AND provider_meeting_id IS NULL AND reviewed_by_account_id IS NOT NULL";
const date = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const schedule = (row: Row) => {
  if (![row.start_time, row.end_time].every(time => /^\d{2}:\d{2}(?::00(?:\.0+)?)?$/.test(String(time)))) {
    return blocked('The lesson time is not recorded at exact minute precision. Review its schedule.');
  }
  return zoomV3Schedule({ ...row, lesson_date: date(row.lesson_date) });
};
const stamp = (row: Row) => ({
  type: 'EXTRA',
  lessonDate: date(row.lesson_date),
  startTime: String(row.start_time).slice(0, 5),
  endTime: String(row.end_time).slice(0, 5),
});

async function read<T>(db: ApplicationDatabase, id: string): Promise<T | null> {
  const row = await db.prepare("SELECT metadata FROM audit_logs WHERE id=?").bind(id).first<Row>();
  return row ? JSON.parse(String(row.metadata)) as T : null;
}

async function slotMeeting(db: ApplicationDatabase, classId: string, slotId: string) {
  const { results } = await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id
    FROM class_slot_provider_mappings pm JOIN zoom_class_mappings m ON m.class_id=? AND m.provider_account_key=pm.provider_account_key
    AND ((m.class_slot_id=pm.slot_id AND m.zoom_meeting_id=pm.external_resource_id)
      OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||pm.slot_id)
    WHERE pm.slot_id=? AND pm.provider='ZOOM' AND pm.status='ACTIVE' AND m.disposition='LINKED'`).bind(classId, slotId).all<Row>();
  return results;
}

// Owner decision 2026-12-23: a Class has one Zoom meeting, so an Extra no longer asks for a Weekly Slot. With
// several Zoom slots on that one meeting, the Extra borrows the nearest Regular after it, whichever slot it is on.
async function nearestLoanSlot(db: ApplicationDatabase, classId: string, slotIds: string[], target?: Row) {
  const { results } = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE li.class_id=? AND li.type='REGULAR'
    AND li.class_slot_id IN (${slotIds.map(() => '?').join(',')}) AND ${loanRules} AND li.lesson_date>?
    ORDER BY li.lesson_date,li.start_time,li.id`).bind(classId, ...slotIds, today()).all<Row>();
  let after = -Infinity;
  try { if (target) after = endOf(schedule(target)); } catch { /* the request's own time check reports this */ }
  const nearest = results.find(row => { try { return Date.parse(schedule(row).startTime) > after; } catch { return false; } });
  return String(nearest?.class_slot_id ?? slotIds[0]);
}

export async function resolveExtraZoomSeries(db: ApplicationDatabase, classId: string, selectedSlotId?: string, target?: Row): Promise<Series> {
  const { results: slots } = await db.prepare("SELECT id,platform_type FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' ORDER BY id").bind(classId).all<Row>();
  const zoomSlots = slots.filter(slot => slot.platform_type === 'ZOOM' && (!selectedSlotId || slot.id === selectedSlotId));
  if (selectedSlotId ? zoomSlots.length !== 1 : slots.length > 0 && !zoomSlots.length) {
    return blocked('Select one active Zoom Weekly Slot for the Extra lesson.');
  }
  let slotId = zoomSlots.length ? String(zoomSlots[0].id) : null;
  if (zoomSlots.length > 1) {
    const all = zoomSlots.map(slot => String(slot.id));
    const meetings = await Promise.all(all.map(id => slotMeeting(db, classId, id)));
    // A Zoom slot with no linked meeting has nothing to lend, so it is left out; any two different meetings block.
    const ids = all.filter((_, index) => meetings[index].length > 0);
    const linked = meetings.filter(rows => rows.length > 0);
    const identity = (rows: Row[]) => rows.length === 1 ? JSON.stringify([rows[0].provider_account_key, String(rows[0].zoom_meeting_id ?? ''), String(rows[0].zoom_host_id ?? '')]) : '';
    if (!linked.length) return blocked('Repair the missing or ambiguous Class Zoom mapping before approving this Extra.');
    if (!identity(linked[0]) || linked.some(rows => identity(rows) !== identity(linked[0]))) {
      return blocked('This Class has more than one Zoom meeting. Fix the Class Zoom setup before scheduling an Extra.');
    }
    slotId = ids.length === 1 ? ids[0] : await nearestLoanSlot(db, classId, ids, target);
  }
  const mappings = slotId
    ? await slotMeeting(db, classId, slotId)
    : (await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id FROM zoom_class_mappings m
        JOIN classes c ON c.id=m.class_id AND c.platform_type='ZOOM'
        WHERE m.class_id=? AND m.class_slot_id IS NULL AND m.disposition='LINKED'`).bind(classId).all<Row>()).results;
  if (mappings.length !== 1) return blocked('Repair the missing or ambiguous Class Zoom mapping before approving this Extra.');
  const { provider_account_key: account, zoom_meeting_id: id, zoom_host_id: host } = mappings[0];
  const meetingId = String(id ?? ''), hostId = String(host ?? '');
  if (!isZoomProviderAccountKey(account) || !/^\d+$/.test(meetingId) || !Number.isSafeInteger(Number(meetingId)) || !hostId) {
    return blocked('Repair the Class Zoom account, meeting or host identity.');
  }
  return { slotId, account, meetingId, hostId };
}

export async function approveExtraZoomBooking(db: ApplicationDatabase, booking: Row, actorId: string, series: Series) {
  validateZoomBookingInput(stamp(booking));
  if (Date.parse(schedule(booking).startTime) <= Date.now()) return blocked('Choose a future time for the Extra lesson.');
  if (await zoomV3ExtraTimeBusy(db, booking, series.account)) return blocked('The Class Zoom account already has a booking at that time.');
  // The approved Extra becomes a BrightPath lesson in the same transaction, so Class Detail, Timetable and the
  // Zoom board show it at once. The Zoom meeting is attached later by the processor; it never gates approval.
  const lessonId = crypto.randomUUID();
  await db.batch([
    db.prepare(`UPDATE zoom_booking_requests SET status='BOOKED',provider_status='DISABLED',provider_meeting_kind='RECURRING',
      provider_account_key=?,reviewed_by_account_id=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='PENDING' AND lesson_type='EXTRA' AND provider_meeting_id IS NULL AND provider_status='DISABLED'`).bind(series.account, actorId, booking.id),
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      SELECT ?,?,'ZOOM_EXTRA_APPROVED','ZOOM_BOOKING',id,? FROM zoom_booking_requests WHERE id=? AND ${activeApproval}
      AND approved_lesson_id IS NULL AND provider_account_key=? AND reviewed_by_account_id=? ON CONFLICT(id) DO NOTHING`)
      .bind(approvalKey(booking.id), actorId, JSON.stringify({ series, classId: booking.class_id, teacherId: booking.teacher_id, target: schedule(booking), lessonId, futureLoan: true, spare: true }), booking.id, series.account, actorId),
    db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type)
      SELECT ?,class_id,?,teacher_id,team_assignment,'EXTRA','ACTIVE',lesson_date,start_time,end_time,notes,calendar_sync_enabled,'ZOOM' FROM zoom_booking_requests
      WHERE id=? AND ${activeApproval} AND approved_lesson_id IS NULL AND provider_account_key=? AND reviewed_by_account_id=?
      AND EXISTS(SELECT 1 FROM audit_logs WHERE id=?) AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)`)
      .bind(lessonId, series.slotId, booking.id, series.account, actorId, approvalKey(booking.id), lessonId),
    db.prepare(`UPDATE zoom_booking_requests SET approved_lesson_id=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND ${activeApproval} AND approved_lesson_id IS NULL AND EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND type='EXTRA')`)
      .bind(lessonId, booking.id, lessonId),
  ]);
  const approval = await read<Approval>(db, approvalKey(booking.id));
  if (!approval) return blocked('This request changed, or has a legacy one-off meeting that needs reconciliation.');
  if (approval.lessonId && !await db.prepare("SELECT 1 FROM zoom_booking_requests WHERE id=? AND approved_lesson_id=?").bind(booking.id, approval.lessonId).first()) {
    return blocked('The approved Extra lesson could not be saved. Refresh and retry the same request.');
  }
}

const matchingSlot = `li.class_id=? AND (li.class_slot_id=? OR (li.class_slot_id IS NULL AND CAST(? AS TEXT) IS NULL))
  AND li.type='REGULAR'`;
const completedSource = `li.status='COMPLETED'
  AND EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.class_id=li.class_id AND ats.status='CLOSED')
  AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='OPEN')`;
const noReplacement = `NOT EXISTS (SELECT 1 FROM lesson_instances repl WHERE repl.replaces_lesson_id=li.id AND repl.status<>'CANCELLED')
  AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests req WHERE req.lesson_type='REPLACEMENT' AND req.status='PENDING'
    AND (req.original_lesson_id=li.id OR (req.original_lesson_id IS NULL AND req.class_id=li.class_id AND req.original_occurrence_date=li.lesson_date)))
  AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-restored-provider:'||li.id)`;
const eligibleSource = `${matchingSlot} AND ${completedSource} AND ${noReplacement}`;
const loanRules = `li.status='ACTIVE' AND li.substitute_teacher_id IS NULL
  AND (li.platform_type IS NULL OR li.platform_type='ZOOM')
  AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id)
  AND ${noReplacement}`;
const loanSource = `${matchingSlot} AND ${loanRules}`;
const sourceParams = (booking: Row, series: Series) => [booking.class_id, series.slotId, series.slotId];

async function meeting(resource: Series) {
  const token = await getZoomAccessToken(resource.account);
  return (await getZoomMeeting(resource.account, token, Number(resource.meetingId), { showPreviousOccurrences: true })).data;
}
type ProviderMeeting = Awaited<ReturnType<typeof meeting>>;

// Zoom can show an occurrence PATCH a moment after it answers. Right after our own PATCH, read again a few
// times until the move is fully visible (one active occurrence at the new time, none left at the old time).
// Reads only: this never authorizes another write. Whatever the last read shows is verified as before.
const SETTLE_READS = 3;
const SETTLE_MS = 1500;
const activeAt = (data: ProviderMeeting, resource: Resource, at: Schedule) => (zoomOccurrenceRows(data, resource) ?? [])
  .filter((row: Record<string, unknown>) => typeof row.start_time === 'string' && Date.parse(row.start_time) === Date.parse(at.startTime)
    && !['deleted', 'cancelled'].includes(String(row.status).toLowerCase())).length;
async function settledMeeting(resource: Resource, from: Schedule, to: Schedule) {
  let data = await meeting(resource);
  for (let read = 0; read < SETTLE_READS && !(activeAt(data, resource, to) === 1 && activeAt(data, resource, from) === 0); read++) {
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS));
    data = await meeting(resource);
  }
  return data;
}

const utc = (value: string) => new Date(Date.parse(value)).toISOString().replace(/\.\d{3}Z$/, 'Z');
// A recurring meeting moves one occurrence by ID. A one-off meeting moves the meeting itself, and only its time:
// topic, timezone, settings and the join link stay as they are. Never PATCH a recurring meeting without its occurrence ID.
async function moveLesson(resource: Resource, token: string, target: Schedule) {
  if (resource.meetingType === 2) {
    return updateZoomMeeting(resource.account, token, Number(resource.meetingId), { startTime: utc(target.startTime), duration: target.duration });
  }
  return patchZoomMeetingOccurrence(resource.account, token, Number(resource.meetingId), resource.occurrenceId, target);
}

const endOf = (value: Schedule) => Date.parse(value.startTime) + value.duration * 60_000;
const today = () => currentMalaysiaDate(new Date(Date.now()));
const canBorrow = (before: Schedule, after: Schedule) => before.startTime.slice(0, 10) > today()
  && Date.parse(before.startTime) > endOf(after) && Date.parse(after.startTime) > Date.now();
const pointerKeyFor = (id: unknown) => `zoom-v3-resource:${String(id)}`;
async function pointerSnapshot(db: ApplicationDatabase, id: unknown) {
  const row = await db.prepare('SELECT metadata FROM audit_logs WHERE id=?').bind(pointerKeyFor(id)).first<Row>();
  return row ? String(row.metadata) : null;
}

async function findSource(db: ApplicationDatabase, booking: Row, series: Series, future = false, cache: { data?: ProviderMeeting } = {}) {
  const { results } = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE ${future ? loanSource + ' AND li.lesson_date>?' : eligibleSource}
    AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-extra-source:'||li.id)
    ORDER BY ${future ? 'li.lesson_date,li.start_time,li.id' : 'li.lesson_date DESC,li.start_time DESC'}`)
    .bind(...sourceParams(booking, series), ...(future ? [today()] : [])).all<Row>();
  if (!results.length) return future ? null : blocked(noSource);

  const provider = cache.data ??= await meeting(series);
  const meetingType = provider.type === 2 ? 2 : provider.type === 8 ? undefined
    : blocked('This Class Zoom meeting has no fixed lesson time to lend. Create a Zoom meeting for this Extra manually.');
  if (future) assertDestinationFree(provider, schedule(booking));
  for (const source of results) {
    const before = schedule(source);
    if (future && !canBorrow(before, schedule(booking))) continue;
    if (results.some(other => other.id !== source.id && same(schedule(other), before))) {
      return blocked('Multiple Regular lessons share this exact Weekly Slot and time. Review their lesson identities.');
    }
    const pointer = await pointerSnapshot(db, source.id);
    // A one-off is lent only while no lifecycle pointer has been recorded for its Regular.
    if (meetingType === 2 && pointer) continue;
    const previous = pointer ? JSON.parse(pointer) : null;
    if (future && previous && (!same(previous.schedule, before) || previous.resource.joinUrl !== provider.join_url
      || previous.resource.meetingType === 2)) continue;
    if (previous && (previous.cancelled || previous.softCancelled || previous.resource.account !== series.account
      || previous.resource.meetingId !== series.meetingId || previous.resource.hostId !== series.hostId || !previous.resource.occurrenceId)) continue;
    const exact = (zoomOccurrenceRows(provider, { meetingType }) ?? []).filter(row => typeof row.start_time === 'string' && Date.parse(row.start_time) === Date.parse(before.startTime)
      && Number(row.duration) === before.duration && !['deleted', 'cancelled'].includes(String(row.status).toLowerCase()));
    if (exact.length === 0) continue;
    if (future && exact.length !== 1) return blocked('Multiple Zoom occurrences match the same Regular lesson.');
    const resource: Resource = captureZoomOccurrence(provider, { ...series, joinUrl: provider.join_url, ...(meetingType && { meetingType, occurrenceId: '' }) },
      before, previous?.resource.occurrenceId ?? "");
    if (!await read(db, occurrenceClaimKey(resource))) return { source, before, resource, pointer };
  }
  if (future) return null;
  return blocked(noSource);
}

function lockRow(db: ApplicationDatabase, state: Receipt) {
  return db.prepare("UPDATE audit_logs SET metadata=metadata WHERE id=? AND metadata=?")
    .bind(zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: state.key }));
}

async function save(db: ApplicationDatabase, before: Receipt, after: Receipt) {
  // Serialize receipt CAS and lock release on the same database row. Merely
  // checking both records in separate statements would permit a write skew.
  const [, result] = await db.batch([
    lockRow(db, before),
    db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?
      AND EXISTS(SELECT 1 FROM audit_logs l WHERE l.id=? AND l.metadata=?)`)
      .bind(JSON.stringify(after), before.key, JSON.stringify(before), zoomV3SeriesLockKey(before.resource), JSON.stringify({ owner: before.key })),
  ]);
  if (Number(result.meta.changes) !== 1) return blocked('This Extra is already processing. Refresh its booking status.');
  return after;
}

async function stillEligible(db: ApplicationDatabase, booking: Row, state: Receipt) {
  const { resource } = state;
  const current = await resolveExtraZoomSeries(db, String(booking.class_id), resource.slotId ?? undefined);
  if (!same(current, { slotId: resource.slotId, account: resource.account, meetingId: resource.meetingId, hostId: resource.hostId })) return false;
  const source = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE li.id=? AND ${state.loan ? loanSource : eligibleSource}`)
    .bind(state.sourceId, ...sourceParams(booking, resource)).first<Row>();
  const currentBooking = await db.prepare(`SELECT b.* FROM zoom_booking_requests b
    WHERE id=? AND ${activeApproval}
    AND EXISTS(SELECT 1 FROM classes c WHERE c.id=b.class_id AND c.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id AND t.status='ACTIVE'
      WHERE ct.class_id=b.class_id AND (ct.teacher_id=b.teacher_id OR b.team_assignment=1))`).bind(booking.id).first<Row>();
  if (state.loan && (!source || state.loan.teacher !== source.teacher_id
    || await pointerSnapshot(db, state.sourceId) !== state.loan.pointer
    || !await approvedLoanLesson(db, state, booking))) return false;
  return Boolean(source && same(schedule(source), state.before) && currentBooking
    && currentBooking.class_id === booking.class_id && currentBooking.teacher_id === booking.teacher_id
    && currentBooking.provider_account_key === resource.account && same(schedule(currentBooking), state.after)
    && await read(db, claimKey(state.sourceId)) === state.key
    && await read(db, occurrenceClaimKey(resource)) === state.key);
}

// Owner decision 2026-12-25: an Extra is one more lesson on the Class Zoom series, nothing is lent. A one-off
// meeting has no series to add to, and an older loan still out must return before the series may change; both
// keep the loan flow below.
async function canAddOccurrence(db: ApplicationDatabase, booking: Row, series: Series) {
  if (!series.slotId || !await linkedMeeting(db, booking.class_id, series)) return false;
  const loans = await db.prepare(`SELECT a.metadata FROM audit_logs a JOIN zoom_booking_requests b ON a.id='zoom-extra-move:'||b.id
    WHERE b.class_id=? AND a.action IN ('ZOOM_EXTRA_LOAN','ZOOM_EXTRA_REVIEW')`).bind(booking.class_id).all<Row>();
  return !loans.results.some(row => {
    const { resource } = JSON.parse(String(row.metadata)) as Receipt;
    return resource.account === series.account && resource.meetingId === series.meetingId;
  });
}

const linkedMeeting = (db: ApplicationDatabase, classId: unknown, series: Series) => db.prepare(`SELECT 1 FROM zoom_class_mappings
  WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND zoom_host_id=? AND class_slot_id IS NOT NULL AND disposition='LINKED'`)
  .bind(classId, series.account, series.meetingId, series.hostId).first();

const place = (value: Schedule) => ({ date: value.startTime.slice(0, 10), time: value.startTime.slice(11, 16), minutes: value.duration });
const pendingFor = (db: ApplicationDatabase, actor: string, classId: unknown, series: Series, vacated: ReturnType<typeof place>[]) =>
  upperPendingStatement(db, actor, { account: series.account, meetingId: series.meetingId, classId: String(classId) }, vacated);

/** Attach the Class meeting to the approved Extra and ask Zoom to follow the timetable, in one transaction. The
 * link is the Class link, so it is right before Zoom shows the new lesson. The caller runs syncUpperLessons. */
async function addExtra(db: ApplicationDatabase, booking: Row, series: Series, lessonId: string, provider: ProviderMeeting) {
  if (String(provider.id) !== series.meetingId || provider.host_id !== series.hostId || !provider.join_url) return blocked('The Zoom meeting does not match the Class mapping.');
  const actor = String(booking.reviewed_by_account_id), after = schedule(booking);
  const state: Receipt = { added: true, key: receiptKey(booking.id), kind: 'EXTRA', phase: 'PUBLISHED', bookingId: String(booking.id), sourceId: '', lessonId,
    resource: { ...series, occurrenceId: '', joinUrl: provider.join_url }, before: after, after };
  const metadata = JSON.stringify(state);
  await lockZoomV3Series(state, actor, db);
  try {
    if (await zoomV3ExtraTimeBusy(db, booking, series.account)) return blocked('The Class Zoom account already has a booking at that time.');
    await db.batch([
      lockRow(db, state),
      // audit_logs.action is NOT NULL: a changed booking, lesson, Class or lock aborts the whole batch.
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT ?,?,CASE WHEN EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)
          AND EXISTS(SELECT 1 FROM zoom_booking_requests b JOIN classes c ON c.id=b.class_id AND c.status='ACTIVE'
            JOIN lesson_instances li ON li.id=b.approved_lesson_id AND li.class_id=b.class_id AND li.type='EXTRA' AND li.status='ACTIVE'
            WHERE b.id=? AND li.id=? AND b.status='BOOKED' AND b.provider_meeting_id IS NULL AND b.lesson_date=li.lesson_date AND b.start_time=li.start_time AND b.end_time=li.end_time
              AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id AND t.status='ACTIVE'
                WHERE ct.class_id=b.class_id AND (ct.teacher_id=b.teacher_id OR b.team_assignment=1)))
          THEN 'ZOOM_EXTRA_ADDED' ELSE NULL END,'ZOOM_BOOKING',?,?`)
        .bind(state.key, actor, zoomV3SeriesLockKey(series), JSON.stringify({ owner: state.key }), booking.id, lessonId, booking.id, metadata),
      db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='BOOKED',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(series.meetingId, booking.id),
      await pendingFor(db, actor, booking.class_id, series, []),
    ]);
  } finally {
    await unlockLoan(db, state).run();
  }
  return { bookingId: String(booking.id), classId: String(booking.class_id), lessonId, joinUrl: provider.join_url, zoomPending: true };
}

/** Cancel gives an added Extra's place on Zoom back; Restore asks for it again. Written with the lesson. */
export async function addedExtraStatements(db: ApplicationDatabase, extra: Extract<RecurringExtraIdentity, { kind: 'OK' }>, actorId: string, cancelled: boolean) {
  const { state, booking } = extra;
  return state.added ? [await pendingFor(db, actorId, booking.class_id, state.resource, cancelled ? [place(state.after)] : [])] : [];
}

export async function processExtraZoomBooking(db: ApplicationDatabase, bookingId: string) {
  const booking = await db.prepare(`SELECT * FROM zoom_booking_requests WHERE id=? AND ${activeApproval}`).bind(bookingId).first<Row>();
  if (!booking) return null;
  const key = receiptKey(bookingId);
  const approval = await read<Approval>(db, approvalKey(bookingId));
  const after = schedule(booking);
  if (!approval || approval.classId !== booking.class_id || approval.teacherId !== booking.teacher_id || !same(approval.target, after)) {
    return blocked('The Extra approval receipt is missing or does not match the current booking.');
  }
  const { series } = approval;
  let state = await read<Receipt>(db, key);
  if (state?.loan?.status === 'NEEDS_REVIEW') return blocked('This occurrence needs Main Admin review.');
  if ((!state || state.phase === 'PREPARED') && Date.parse(after.startTime) <= Date.now()) {
    return blocked('The approved Extra time has passed. Schedule a new Extra for a future time.');
  }
  if (!state) {
    const current = await resolveExtraZoomSeries(db, String(booking.class_id), series.slotId ?? undefined);
    if (!same(current, series)) return blocked('The approved Weekly Slot mapping changed. Review the Class Zoom mapping.');
    // Approvals saved without futureLoan (before #395, or while its flag was off) keep completed-Regular selection.
    // Every later approval first borrows the nearest future Regular. When none can be lent now, it moves a
    // completed Regular's spent occurrence for good. With neither, findSource blocks with a manual-meeting notice.
    const cache: { data?: ProviderMeeting } = {};
    if (approval.spare && approval.lessonId && await canAddOccurrence(db, booking, series)) {
      cache.data = await meeting(series);
      if (cache.data.type === 8) return addExtra(db, booking, series, approval.lessonId, cache.data);
    }
    let selected = approval.futureLoan === true ? await findSource(db, booking, series, true, cache) : null;
    const future = Boolean(selected);
    selected ??= await findSource(db, booking, series, false, cache);
    if (!selected) return null;
    const initial: Receipt = { key, kind: 'EXTRA', phase: 'PREPARED', bookingId, lessonId: approval.lessonId ?? crypto.randomUUID(),
      sourceId: String(selected.source.id), resource: selected.resource, before: selected.before, after };
    if (future) {
      initial.loan = { status: 'BORROWING', classId: String(booking.class_id), teacher: selected.source.teacher_id,
        pointer: selected.pointer, takenAt: Date.now() };
      if (!await approvedLoanLesson(db, initial, booking)) return blocked('The approved Extra lesson has changed.');
    }
    const actor = String(booking.reviewed_by_account_id);
    await lockZoomV3Series(initial, actor, db);
    try {
      const initialMetadata = JSON.stringify(initial);
      const sourceClaim = claimKey(initial.sourceId), occurrenceClaim = occurrenceClaimKey(initial.resource);
      const reserve = (id: string, entityType: string, entityId: string) => db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT ?,?,'ZOOM_EXTRA_SOURCE',?,?,? WHERE EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)
        ON CONFLICT(id) DO NOTHING`).bind(id, actor, entityType, entityId, JSON.stringify(key), key, initialMetadata);
      await db.batch([
        lockRow(db, initial),
        db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
          SELECT ?,?,'${future ? 'ZOOM_EXTRA_LOAN' : 'ZOOM_EXTRA_MOVE'}','ZOOM_BOOKING',?,? WHERE NOT EXISTS(SELECT 1 FROM audit_logs WHERE id IN (?,?))
          AND EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?) ON CONFLICT(id) DO NOTHING`)
          .bind(key, actor, bookingId, initialMetadata, sourceClaim, occurrenceClaim, zoomV3SeriesLockKey(initial.resource), JSON.stringify({ owner: key })),
        reserve(sourceClaim, 'LESSON_INSTANCE', initial.sourceId),
        reserve(occurrenceClaim, 'ZOOM_OCCURRENCE', initial.sourceId),
      ]);
      state = await read<Receipt>(db, key);
    } catch (error) {
      await releasePreparedLock(db, initial);
      throw error;
    }
    if (!state) {
      await releasePreparedLock(db, initial);
      return null;
    }
  }

  if (state.phase === 'PUBLISHED') return null;
  await lockZoomV3Series(state, String(booking.reviewed_by_account_id), db);
  const locked = state;
  state = await read<Receipt>(db, key);
  if (!state) { await unlockLoan(db, locked).run(); return null; }
  if (state.phase === 'PUBLISHED' || state.loan?.status === 'NEEDS_REVIEW') {
    await releasePreparedLock(db, state);
    return null;
  }
  try {
    const prepared = state;
    const future = prepared.loan;
    let firstGet = true, moved = false;
    let loanToken: string | undefined;
    if (future && prepared.phase === 'PREPARED' && (!canBorrow(prepared.before, prepared.after)
      || !await stillEligible(db, booking, prepared))) {
      await abandonPrepared(db, prepared);
      return null;
    }
    const verified: Receipt = await runZoomOccurrenceV3(state, {
      get: async (resource: Resource) => {
        const data = moved ? await settledMeeting(resource, prepared.before, prepared.after) : await meeting(resource);
        if (future && firstGet && prepared.phase === 'PREPARED') assertDestinationFree(data, prepared.after);
        firstGet = false;
        return data;
      },
      save: async (before: Receipt, after: Receipt) => {
        if (future && after.phase === 'MUTATING') loanToken = await getZoomAccessToken(before.resource.account);
        if (future && after.phase === 'MUTATING' && !canBorrow(before.before, before.after)) {
          return blocked('The borrowing window closed. Recheck the next Regular lesson.');
        }
        return save(db, before, after);
      },
      guard: async () => await stillEligible(db, booking, prepared)
        && !await zoomV3ExtraTimeBusy(db, booking, prepared.resource.account),
      mutate: async (resource: Resource, target: Schedule) => {
        const token = loanToken ?? await getZoomAccessToken(resource.account);
        if (future && !canBorrow(prepared.before, prepared.after)) {
          // This invocation won the CAS but has not sent anything. Expire its reservation.
          const current = await read<Receipt>(db, prepared.key);
          if (current?.phase === 'MUTATING' && current.loan?.takenAt === future.takenAt) {
            await save(db, current, prepared);
            await abandonPrepared(db, prepared);
          }
          return;
        }
        moved = true;
        await moveLesson(resource, token, target);
      },
    });
    await publish(db, booking, verified);
    return { bookingId, classId: String(booking.class_id), lessonId: verified.lessonId, joinUrl: verified.resource.joinUrl, zoomPending: false };
  } catch (error) {
    // A failed preflight has sent no PATCH. Release only the exact still-PREPARED
    // receipt so the Extra can be cancelled or reselected on the next tick.
    if (state.loan && state.phase === 'PREPARED' && same(await read(db, state.key), state)) {
      await abandonPrepared(db, state);
    }
    throw error;
  } finally {
    await releasePreparedLock(db, state);
  }
}

async function releasePreparedLock(db: ApplicationDatabase, state: Receipt) {
  // The CAS that authorizes PATCH also requires ownership of this same lock.
  await db.batch([
    lockRow(db, state),
    db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?
      AND NOT EXISTS(SELECT 1 FROM audit_logs a WHERE a.id=? AND a.metadata<>?)`)
      .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: state.key }), state.key,
        ['PREPARED', 'PUBLISHED'].includes(state.phase) ? JSON.stringify(state) : ''),
  ]);
}

async function publish(db: ApplicationDatabase, booking: Row, state: Receipt) {
  if (!await stillEligible(db, booking, state)) return blocked('The provider result is retained. The Class, source or booking changed before publication.');
  const { resource } = state;
  const receipt = JSON.stringify(state);
  await db.batch([
    lockRow(db, state),
    // Lock the receipt and booking and abort the batch on a losing publisher.
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN metadata=? AND EXISTS(SELECT 1 FROM audit_logs l WHERE l.id=? AND l.metadata=?)
      THEN action ELSE NULL END WHERE id=?`).bind(receipt, zoomV3SeriesLockKey(resource), JSON.stringify({ owner: state.key }), state.key),
    db.prepare(`UPDATE zoom_booking_requests SET updated_at=CURRENT_TIMESTAMP WHERE id=? AND ${activeApproval}`).bind(booking.id),
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS (SELECT 1 FROM zoom_booking_requests WHERE id=? AND ${activeApproval})
      AND EXISTS(SELECT 1 FROM lesson_instances li WHERE li.id=? AND ${state.loan ? loanSource : eligibleSource}) THEN action ELSE NULL END WHERE id=?`)
      .bind(booking.id, state.sourceId, ...sourceParams(booking, resource), state.key),
    // Approval already created this lesson. Only a legacy approval without a lesson row inserts it here.
    db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type)
      SELECT ?,class_id,?,teacher_id,team_assignment,'EXTRA','ACTIVE',lesson_date,start_time,end_time,notes,calendar_sync_enabled,'ZOOM' FROM zoom_booking_requests
      WHERE id=? AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)`)
      .bind(state.lessonId, resource.slotId, booking.id, state.lessonId),
    db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='BOOKED',approved_lesson_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .bind(resource.meetingId, state.lessonId, booking.id),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=?").bind(JSON.stringify({ ...state, phase: 'PUBLISHED', ...(state.loan && { loan: { ...state.loan, status: 'ON_LOAN' } }) }), state.key),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?")
      .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(resource), JSON.stringify({ owner: state.key })),
  ]);
}

export async function extraZoomMeetingResource(db: ApplicationDatabase, booking: Row, lessonId: string) {
  const state = await read<Receipt>(db, receiptKey(booking.id));
  if (state?.phase !== 'PUBLISHED' || (state.loan && state.loan.status !== 'ON_LOAN') || state.lessonId !== lessonId
    || (!state.added && !hasVerifiedOccurrence(state.resource, state.verifiedOccurrenceId))
    || state.resource.account !== booking.provider_account_key || state.resource.meetingId !== booking.zoom_meeting_id
    || !same(state.after, schedule(booking))) return null;
  const provider = await meeting(state.resource);
  // An added Extra may share the day's occurrence or belong to a later period: the Class link is its link.
  if (!state.added) captureZoomOccurrence(provider, state.resource, state.after, state.verifiedOccurrenceId);
  return provider.join_url;
}

export type RecurringExtraIdentity =
  | { kind: 'NONE' }
  | { kind: 'BLOCKED'; message: string }
  | { kind: 'UNPUBLISHED'; booking: Row; series: Series }
  | { kind: 'OK'; booking: Row; state: Receipt };

/**
 * Exact identity of an approved recurring Zoom Extra: the booking, the lesson row
 * and the durable PUBLISHED move receipt must all agree. Read-only. `NONE` means
 * the lesson is not a recurring Zoom Extra; `BLOCKED` means it is one whose
 * identity cannot be proven, so a caller must fail closed.
 */
export async function recurringExtraIdentity(db: ApplicationDatabase, lesson: Row): Promise<RecurringExtraIdentity> {
  if (lesson.type !== 'EXTRA') return { kind: 'NONE' };
  const booking = await db.prepare("SELECT * FROM zoom_booking_requests WHERE approved_lesson_id=? AND lesson_type='EXTRA' AND provider_meeting_kind='RECURRING' LIMIT 1")
    .bind(lesson.id).first<Row>();
  if (!booking) return { kind: 'NONE' };
  const unproven = (message: string): RecurringExtraIdentity => ({ kind: 'BLOCKED', message });
  const state = await read<Receipt>(db, receiptKey(booking.id));
  if (!state && !booking.provider_meeting_id) {
    // Approved in BrightPath, no Zoom meeting attached and no provider work started.
    if (booking.status === 'CANCELLED') return unproven('This Extra was cancelled before a Zoom meeting was assigned. Request a new Extra.');
    const approval = await read<Approval>(db, approvalKey(booking.id));
    if (booking.status === 'BOOKED' && booking.provider_status === 'DISABLED' && approval && approval.lessonId === lesson.id
      && String(booking.approved_lesson_id) === String(lesson.id) && booking.class_id === lesson.class_id && booking.teacher_id === lesson.teacher_id) {
      return { kind: 'UNPUBLISHED', booking, series: approval.series };
    }
  }
  if (state?.loan && !['ON_LOAN', 'RETURNED_EARLY'].includes(state.loan.status)) {
    return unproven('The Zoom occurrence return is being verified. Check the Zoom Schedule.');
  }
  if (!state || state.phase !== 'PUBLISHED' || state.kind !== 'EXTRA' || state.bookingId !== booking.id
    || state.lessonId !== lesson.id || (!state.added && !hasVerifiedOccurrence(state.resource, state.verifiedOccurrenceId))) {
    return unproven('The recurring Extra has no published provider receipt for this exact lesson.');
  }
  const { resource } = state;
  try {
    if (booking.status !== 'BOOKED' || booking.provider_status !== 'BOOKED' || booking.class_id !== lesson.class_id
      || booking.teacher_id !== lesson.teacher_id || booking.provider_account_key !== resource.account
      || String(booking.provider_meeting_id) !== resource.meetingId
      || String(lesson.class_slot_id ?? '') !== String(resource.slotId ?? '')
      || !same(schedule(booking), state.after) || !same(schedule(lesson), state.after)) {
      return unproven('The recurring Extra booking, lesson and provider receipt no longer match.');
    }
  } catch {
    return unproven('The recurring Extra schedule could not be verified.');
  }
  return { kind: 'OK', booking, state };
}

export type RecurringExtra = Extract<RecurringExtraIdentity, { kind: 'OK' }>;

/**
 * Serialize a BrightPath-only Soft Cancel / Restore with every other lifecycle operation on the same
 * Zoom parent meeting (the same account-qualified lock Regular Soft Cancel/Restore, Replacement and
 * Edit use). A busy lock fails closed; the lock is always released, and never touches Zoom.
 */
export async function withRecurringExtraLock<T>(db: ApplicationDatabase, extra: RecurringExtra, actorId: string, work: () => Promise<T>): Promise<T> {
  const owner = { key: `zoom-extra-soft:${String(extra.booking.approved_lesson_id)}`, resource: extra.state.resource };
  await lockZoomV3Series(owner, actorId, db);
  try {
    return await work();
  } finally {
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?")
      .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(owner.resource), JSON.stringify({ owner: owner.key })).run();
  }
}

/**
 * BrightPath-only Cancel of an approved Extra that has no Zoom meeting yet. It takes the same account-qualified
 * series lock as the processor, so it cannot interleave with a provider mutation, and it refuses once any provider
 * receipt exists (that Extra must be reconciled first). One guarded batch cancels the lesson and its booking.
 */
export async function cancelUnpublishedExtra(db: ApplicationDatabase, extra: Extract<RecurringExtraIdentity, { kind: 'UNPUBLISHED' }>, lesson: Row, actorId: string,
  input: { reason: unknown; operatorTeacherId: unknown; authorized: () => Promise<boolean> }) {
  const { booking, series } = extra;
  const owner = { key: `zoom-extra-soft:${String(lesson.id)}`, resource: { ...series, occurrenceId: '', joinUrl: '' } as Resource };
  await lockZoomV3Series(owner, actorId, db);
  try {
    if (!await input.authorized()) return blocked('Current lesson permission denied.');
    if (await read(db, receiptKey(booking.id))) return blocked('Zoom work has started for this Extra. Reconcile it before cancelling.');
    const qrRevision = Number((await db.prepare("SELECT qr_revision FROM lesson_instances WHERE id=?").bind(lesson.id).first<Row>())?.qr_revision ?? 0);
    const guard = `id=? AND class_id=? AND type='EXTRA' AND status='ACTIVE' AND COALESCE(teacher_id,'')=? AND COALESCE(substitute_teacher_id,'')=?
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id)
      AND EXISTS(SELECT 1 FROM audit_logs lk WHERE lk.id=? AND lk.metadata=?)
      AND NOT EXISTS(SELECT 1 FROM audit_logs rc WHERE rc.id=?)
      AND EXISTS(SELECT 1 FROM zoom_booking_requests zb WHERE zb.id=? AND zb.approved_lesson_id=lesson_instances.id AND zb.lesson_type='EXTRA'
        AND zb.provider_meeting_kind='RECURRING' AND zb.status='BOOKED' AND zb.provider_status='DISABLED' AND zb.provider_meeting_id IS NULL)`;
    const values = [lesson.id, lesson.class_id, lesson.teacher_id ?? '', lesson.substitute_teacher_id ?? '',
      zoomV3SeriesLockKey(series), JSON.stringify({ owner: owner.key }), receiptKey(booking.id), booking.id];
    const writes = await db.batch([
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'LESSON_CANCELLED','LESSON_INSTANCE',id,? FROM lesson_instances WHERE ${guard}`)
        .bind(crypto.randomUUID(), actorId, JSON.stringify({ scheduledTeacherId: lesson.teacher_id ?? null, operatorTeacherId: input.operatorTeacherId ?? null, zoomRecurringExtra: true, providerWrites: 0 }), ...values),
      db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason=?,updated_at=CURRENT_TIMESTAMP WHERE ${guard}`).bind(input.reason, ...values),
      db.prepare(`UPDATE zoom_booking_requests SET status='CANCELLED',provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='BOOKED' AND provider_status='DISABLED' AND provider_meeting_id IS NULL AND approved_lesson_id=?
        AND EXISTS(SELECT 1 FROM lesson_instances t WHERE t.id=? AND t.status='CANCELLED')`).bind(booking.id, lesson.id, lesson.id),
      db.prepare("UPDATE lesson_instances SET qr_revision=? WHERE id=? AND class_id=? AND type='EXTRA' AND status='CANCELLED' AND qr_revision=?").bind(qrRevision, lesson.id, lesson.class_id, qrRevision + 1),
    ]);
    if (Number(writes[1].meta.changes) === 1) return { unchanged: false };
    const current = await db.prepare("SELECT status FROM lesson_instances WHERE id=? AND class_id=?").bind(lesson.id, lesson.class_id).first<Row>();
    if (current?.status !== 'CANCELLED') throw Object.assign(new Error('This lesson changed during cancellation. Refresh the exact lesson before retrying.'), { code: 'SHARED_OCCURRENCE_CHANGED' });
    return { unchanged: true };
  } finally {
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?")
      .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(series), JSON.stringify({ owner: owner.key })).run();
  }
}

/** Restoring must not double-book the Class Zoom account (the released time may have been taken). */
export async function recurringExtraTimeBusy(db: ApplicationDatabase, extra: RecurringExtra) {
  return zoomV3ExtraTimeBusy(db, extra.booking, extra.state.resource.account);
}

/**
 * Commit-time predicate for the exact lesson update, evaluated inside the same atomic statement: this
 * operation still owns the series lock, the published receipt is byte-identical, and the booking still
 * names this exact lesson, account and meeting. Any drift makes the write match zero rows.
 */
export function recurringExtraCommitGuard(extra: RecurringExtra, db?: ApplicationDatabase) {
  const { booking, state } = extra;
  return {
    // An early return freed the original claims. A later Restore queues a fresh
    // selection in the same transaction as reactivation, retaining the lesson ID.
    requeue: db && state.loan?.status === 'RETURNED_EARLY' ? [
      db.prepare(`UPDATE zoom_booking_requests SET provider_status='DISABLED',provider_meeting_id=NULL,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND approved_lesson_id=? AND EXISTS(SELECT 1 FROM lesson_instances WHERE id=? AND status='ACTIVE')
        AND EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)`)
        .bind(booking.id, state.lessonId, state.lessonId, state.key, JSON.stringify(state)),
      db.prepare(`UPDATE audit_logs SET id=? WHERE id=? AND metadata=? AND EXISTS(
        SELECT 1 FROM zoom_booking_requests WHERE id=? AND provider_meeting_id IS NULL AND provider_status='DISABLED')`)
        .bind(`${state.key}:returned:${crypto.randomUUID()}`, state.key, JSON.stringify(state), booking.id),
    ] : [],
    sql: `EXISTS(SELECT 1 FROM audit_logs lk WHERE lk.id=? AND lk.metadata=?)
      AND EXISTS(SELECT 1 FROM audit_logs rc WHERE rc.id=? AND rc.metadata=?)
      AND EXISTS(SELECT 1 FROM zoom_booking_requests zb WHERE zb.id=? AND zb.approved_lesson_id=? AND zb.lesson_type='EXTRA' AND zb.provider_meeting_kind='RECURRING'
        AND zb.status='BOOKED' AND zb.provider_status='BOOKED' AND zb.provider_account_key=? AND CAST(zb.provider_meeting_id AS TEXT)=? AND zb.class_id=? AND COALESCE(zb.teacher_id,'')=?)`,
    values: [
      zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: `zoom-extra-soft:${String(booking.approved_lesson_id)}` }),
      state.key, JSON.stringify(state),
      booking.id, booking.approved_lesson_id, state.resource.account, state.resource.meetingId, booking.class_id, booking.teacher_id ?? '',
    ],
  };
}

/** Read-only provider check (GET only) that the exact moved occurrence still exists at the saved schedule. An added
 * Extra needs none: the timetable decides and Zoom follows it. */
export async function verifyRecurringExtraProvider(db: ApplicationDatabase, identity: Extract<RecurringExtraIdentity, { kind: 'OK' }>) {
  const { state, booking } = identity;
  if (state.added) {
    if (!await linkedMeeting(db, booking.class_id, state.resource)) return blocked('The Class Zoom mapping changed since this Extra was published.');
    return;
  }
  const current = await resolveExtraZoomSeries(db, String(booking.class_id), state.resource.slotId ?? undefined);
  if (!same(current, { slotId: state.resource.slotId, account: state.resource.account, meetingId: state.resource.meetingId, hostId: state.resource.hostId })) {
    return blocked('The Class Zoom mapping changed since this Extra was published.');
  }
  const provider = await meeting(state.resource);
  if (state.loan?.status === 'RETURNED_EARLY') {
    if (Date.parse(state.after.startTime) <= Date.now()) return blocked('A fresh future Zoom loan is unavailable.');
    const returned = state.loan.restore?.verifiedOccurrenceId;
    if (!hasVerifiedOccurrence(state.resource, returned)) return blocked('Missing verified return.');
    captureZoomOccurrence(provider, state.resource, state.before, returned);
    return;
  }
  captureZoomOccurrence(provider, state.resource, state.after, state.verifiedOccurrenceId);
}

export async function processApprovedZoomExtras(
  db: ApplicationDatabase,
  published: (result: NonNullable<Awaited<ReturnType<typeof processExtraZoomBooking>>>) => Promise<void>,
  notifyReview?: (bookingId: string, regular: string) => Promise<void>,
) {
  // Drain existing loans first. Read only active receipts.
  const loans = await db.prepare(`SELECT a.account_id,a.metadata FROM zoom_booking_requests b
    JOIN audit_logs a ON a.id='zoom-extra-move:'||b.id
    WHERE b.lesson_type='EXTRA' AND b.provider_meeting_kind='RECURRING' AND a.action='ZOOM_EXTRA_LOAN'`).all<Row>();
  for (const row of loans.results) {
    try {
      await processReturn(db, JSON.parse(String(row.metadata)), String(row.account_id));
    } catch {
      console.warn('brightpath_zoom_extra_return_pending');
    }
  }
  if (notifyReview) {
    const reviews = await db.prepare("SELECT a.metadata FROM zoom_booking_requests b JOIN audit_logs a ON a.id='zoom-extra-move:'||b.id WHERE b.lesson_type='EXTRA' AND a.action='ZOOM_EXTRA_REVIEW'").all<Row>();
    for (const row of reviews.results) {
      const state: Receipt = JSON.parse(String(row.metadata));
      await notifyReview(state.bookingId, localStamp(state.before)).catch(() => console.warn('zoom_extra_review_notice_failed'));
    }
  }
  // The earliest Extra gets the first eligible source. A request whose date is long past and that never
  // started a provider receipt can no longer be processed; it must not starve later requests.
  const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const { results } = await db.prepare(`SELECT id FROM zoom_booking_requests z WHERE ${activeApproval}
    AND NOT EXISTS(SELECT 1 FROM audit_logs r WHERE r.id='zoom-extra-move:'||z.id AND r.action='ZOOM_EXTRA_REVIEW')
    AND (lesson_date>=? OR EXISTS(SELECT 1 FROM audit_logs r WHERE r.id='zoom-extra-move:'||z.id))
    ORDER BY lesson_date,start_time,id LIMIT 20`).bind(cutoff).all<Row>();
  for (const booking of results) {
    try {
      const result = await processExtraZoomBooking(db, String(booking.id));
      if (result) await published(result);
    } catch (error) {
      console.warn('brightpath_zoom_extra_pending', { bookingId: booking.id, reason: error instanceof ZoomV3Blocked ? error.message : 'Provider or database verification failed.' });
    } finally {
      await db.prepare(`UPDATE zoom_booking_requests SET updated_at=CURRENT_TIMESTAMP WHERE id=? AND ${activeApproval}`).bind(booking.id).run();
    }
  }
}

async function approvedLoanLesson(db: ApplicationDatabase, state: Receipt, booking: Row) {
  const extra = await db.prepare(`SELECT * FROM lesson_instances WHERE id=? AND class_id=? AND COALESCE(teacher_id,'')=?
    AND type='EXTRA' AND status='ACTIVE' AND platform_type='ZOOM'
    AND NOT EXISTS(SELECT 1 FROM attendance_sessions WHERE lesson_instance_id=?)`)
    .bind(state.lessonId, booking.class_id, booking.teacher_id ?? '', state.lessonId).first<Row>();
  return extra && booking.approved_lesson_id === extra.id && extra.class_slot_id === state.resource.slotId
    && same(schedule(extra), state.after);
}

function assertDestinationFree(data: Awaited<ReturnType<typeof meeting>>, target: Schedule) {
  if (data.occurrences?.some(row => row.start_time && !['cancelled', 'deleted'].includes(String(row.status).toLowerCase())
    && Date.parse(row.start_time) === Date.parse(target.startTime))) {
    return blocked('Another occurrence occupies the destination. Check the Zoom series.');
  }
}

// A losing CAS must roll back the whole batch, including claims and the V3 pointer.
function receiptFence(db: ApplicationDatabase, state: Receipt) {
  return db.prepare(`UPDATE audit_logs SET action=CASE WHEN metadata=? AND EXISTS(
    SELECT 1 FROM audit_logs WHERE id=? AND metadata=?) THEN action ELSE NULL END WHERE id=?`)
    .bind(JSON.stringify(state), zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: state.key }), state.key);
}
function unlockLoan(db: ApplicationDatabase, state: Receipt) {
  return db.prepare('UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?')
    .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: state.key }));
}
function releaseClaims(db: ApplicationDatabase, state: Receipt) {
  return db.prepare("DELETE FROM audit_logs WHERE id IN (?,?) AND metadata=? AND action='ZOOM_EXTRA_SOURCE'")
    .bind(claimKey(state.sourceId), occurrenceClaimKey(state.resource), JSON.stringify(state.key));
}
async function abandonPrepared(db: ApplicationDatabase, state: Receipt) {
  if (state.phase !== 'PREPARED' || !state.loan) return;
  await db.batch([lockRow(db, state), receiptFence(db, state), releaseClaims(db, state),
    db.prepare("UPDATE audit_logs SET id=?,action='ZOOM_EXTRA_RELEASED' WHERE id=?")
      .bind(`${state.key}:released:${crypto.randomUUID()}`, state.key), unlockLoan(db, state)]);
}

async function returnEligible(db: ApplicationDatabase, state: Receipt) {
  const { account, meetingId, hostId, slotId } = state.resource;
  const loan = state.loan!;
  if (!same(await resolveExtraZoomSeries(db, loan.classId, slotId ?? undefined), { slotId, account, meetingId, hostId })) return false;
  const source = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE li.id=? AND ${loanSource}
    AND EXISTS(SELECT 1 FROM classes c WHERE c.id=li.class_id AND c.status='ACTIVE')`)
    .bind(state.sourceId, loan.classId, slotId, slotId).first<Row>();
  return Boolean(source && source.teacher_id === loan.teacher && same(schedule(source), state.before)
    && await pointerSnapshot(db, state.sourceId) === loan.pointer
    && await read(db, claimKey(state.sourceId)) === state.key
    && await read(db, occurrenceClaimKey(state.resource)) === state.key);
}

async function publishReturn(db: ApplicationDatabase, state: Receipt, actor: string) {
  const loan = state.loan!, move = loan.restore!;
  if (move.phase !== 'VERIFIED' || !hasVerifiedOccurrence(state.resource, move.verifiedOccurrenceId)) return blocked('Return verification missing.');
  const pointer = {
    ...(loan.pointer ? JSON.parse(loan.pointer) : {}),
    resource: { ...state.resource, occurrenceId: move.verifiedOccurrenceId },
    schedule: state.before, cancelled: false, generation: crypto.randomUUID(), receiptKey: state.key,
  };
  const pointerId = pointerKeyFor(state.sourceId);
  const finished = { ...state, loan: { ...loan, status: loan.early ? 'RETURNED_EARLY' : 'RESTORED', warning: undefined } };
  // A one-off keeps its meeting ID and has no occurrence ID, and it was lent only without a pointer. Recording
  // one now would make later lifecycle work read it as a restored one-off, so the Regular keeps no pointer.
  const record = state.resource.meetingType === 2 ? [
    db.prepare("UPDATE audit_logs SET action='ZOOM_EXTRA_RETURNED',metadata=? WHERE id=?").bind(JSON.stringify(finished), state.key),
  ] : [
    db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
      VALUES(?,?,'ZOOM_LIFECYCLE_V3','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO UPDATE
      SET metadata=excluded.metadata WHERE audit_logs.metadata=?`).bind(pointerId, actor, state.sourceId, JSON.stringify(pointer), loan.pointer),
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)
      THEN 'ZOOM_EXTRA_RETURNED' ELSE NULL END,metadata=? WHERE id=?`)
      .bind(pointerId, JSON.stringify(pointer), JSON.stringify(finished), state.key),
  ];
  await db.batch([
    lockRow(db, state), receiptFence(db, state),
    db.prepare(`UPDATE audit_logs SET action=CASE WHEN EXISTS(SELECT 1 FROM lesson_instances li WHERE li.id=? AND ${loanSource})
      THEN action ELSE NULL END WHERE id=?`).bind(state.sourceId, loan.classId, state.resource.slotId, state.resource.slotId, state.key),
    ...record,
    releaseClaims(db, state), unlockLoan(db, state),
  ]);
}

function returnDue(state: Receipt, extra: Row, now: number) {
  const end = endOf(state.after);
  // A committed manual cancellation ends the loan immediately, even if the Extra has started.
  if (extra.status === 'CANCELLED') return true;
  if (now < end) return false;
  return (extra.status === 'COMPLETED' && Number(extra.closed) === 1)
    || now >= Math.min(end + 60 * 60_000, Date.parse(state.before.startTime) - 30 * 60_000);
}

async function flagReview(db: ApplicationDatabase, state: Receipt, warning: string) {
  const review = { ...state, loan: { ...state.loan, status: 'NEEDS_REVIEW', warning } };
  await db.batch([lockRow(db, state), receiptFence(db, state),
    db.prepare("UPDATE audit_logs SET action='ZOOM_EXTRA_REVIEW',metadata=? WHERE id=?")
      .bind(JSON.stringify(review), state.key), unlockLoan(db, state)]);
}

async function processReturn(db: ApplicationDatabase, initial: Receipt, actor: string) {
  const deadline = Date.parse(initial.before.startTime);
  const now = Date.now();
  if (initial.loan!.status === 'BORROWING' && now < Date.parse(initial.after.startTime)) return;
  if (initial.loan!.status === 'ON_LOAN' && now < endOf(initial.after)) {
    const extra = await db.prepare("SELECT status FROM lesson_instances WHERE id=?").bind(initial.lessonId).first<Row>();
    if (extra?.status !== 'CANCELLED') return;
  }
  // The backoff only spaces out another PATCH. Checking by GET whether Zoom now shows the last one is always allowed.
  const backingOff = now < Math.min(initial.loan!.retryAt ?? 0, deadline);
  if (backingOff && initial.loan!.restore?.phase !== 'MUTATING') return;
  await lockZoomV3Series(initial, actor, db);
  let state = initial;
  try {
    const current = await read<Receipt>(db, initial.key);
    if (!current || !same(initial, current)) {
      if (!current || ['RESTORED', 'RETURNED_EARLY', 'NEEDS_REVIEW'].includes(current.loan?.status ?? '')) await unlockLoan(db, initial).run();
      return;
    }
    const loan = state.loan!;
    if (loan.status === 'BORROWING') {
      // Uncertain outbound writes are GET-only in the booking processor. Never reassign their claims.
      if (now >= Date.parse(state.after.startTime)) {
        if (state.phase === 'PREPARED') return await abandonPrepared(db, state);
        return await flagReview(db, state, 'The outbound Zoom occurrence is unverified.');
      }
      return;
    }
    if (!loan.restore) {
      const extra = await db.prepare(`SELECT li.*, CASE WHEN EXISTS(SELECT 1 FROM attendance_sessions a
        WHERE a.lesson_instance_id=li.id AND a.status='CLOSED') THEN 1 ELSE 0 END AS closed
        FROM lesson_instances li WHERE li.id=? AND li.class_id=? AND li.type='EXTRA'`)
        .bind(state.lessonId, loan.classId).first<Row>();
      if (!extra || !same(schedule(extra), state.after)) return await flagReview(db, state, 'Extra schedule changed.');
      if (!returnDue(state, extra, now)) return;
      const restore: ReturnMove = { kind: 'EXTRA_RESTORE', phase: 'PREPARED',
        resource: { ...state.resource, occurrenceId: state.verifiedOccurrenceId! }, before: state.after, after: state.before };
      state = await save(db, state, { ...state, loan: { ...loan, status: 'RESTORING', restore,
        early: extra.status === 'CANCELLED', attempt: 1 } });
    }

    let move = state.loan!.restore!;
    if (move.phase === 'MUTATING') {
      const data = await meeting(move.resource);
      if (unchangedZoomReturn(data, move)) {
        if (backingOff) return;
        if (Date.now() >= deadline) return await flagReview(db, state, 'Regular start reached before return.');
        // The backoff elapsed. Archive the exact unchanged attempt before arming another PATCH.
        const retry: ReturnMove = { kind: move.kind, phase: 'PREPARED', resource: move.resource, before: move.before, after: move.after };
        const next: Receipt = { ...state, loan: { ...state.loan!, restore: retry, retryBaseline: move, attempt: state.loan!.attempt! + 1 } };
        await db.batch([lockRow(db, state), receiptFence(db, state),
          db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
            VALUES(?,?,'ZOOM_EXTRA_UNCHANGED','ZOOM_BOOKING',?,?)`)
            .bind(crypto.randomUUID(), actor, state.bookingId, JSON.stringify(state)),
          db.prepare('UPDATE audit_logs SET metadata=? WHERE id=?').bind(JSON.stringify(next), state.key)]);
        state = next;
        move = retry;
      }
    }
    let beforePatch = move.phase === 'PREPARED', moved = false;
    await runZoomOccurrenceV3(move, {
      get: async (resource: Resource) => {
        const data = moved ? await settledMeeting(resource, move.before, move.after) : await meeting(resource);
        if (beforePatch) {
          if (!same({topic:data.topic,timezone:data.timezone,recurrence:data.recurrence}, state.parent)) {
            return blocked('Zoom parent changed while the occurrence was on loan.');
          }
          if (state.loan!.retryBaseline && !unchangedZoomReturn(data, state.loan!.retryBaseline)) {
            return blocked('Zoom changed between return attempts.');
          }
          assertDestinationFree(data, move.after);
          const exact = captureZoomOccurrence(data, resource, move.before, '');
          if (exact.occurrenceId !== resource.occurrenceId) return blocked('The lent occurrence ID changed.');
          beforePatch = false;
        }
        return data;
      },
      guard: () => returnEligible(db, state),
      save: async (_before: ReturnMove, after: ReturnMove) => {
        if (after.phase === 'MUTATING' && Date.now() >= deadline) return blocked('Regular start reached before return.');
        const delay = [2, 5, 10, 15][Math.min(3, state.loan!.attempt! - 1)];
        state = await save(db, state, { ...state, loan: { ...state.loan!, restore: after, retryBaseline: undefined,
          retryAt: after.phase === 'MUTATING' ? Date.now() + delay * 60_000 : undefined } });
        return after;
      },
      mutate: async (resource: Resource, target: Schedule) => {
        const token = await getZoomAccessToken(resource.account);
        if (Date.now() < deadline) { moved = true; await moveLesson(resource, token, target); }
      },
    });
    await publishReturn(db, state, actor);
  } catch (error) {
    if (!same(state, await read(db, state.key))) return;
    if (Date.now() >= deadline) return await flagReview(db, state, 'Regular start reached without a confirmed return.');
    if (error instanceof ZoomV3Blocked) {
      const move = state.loan!.restore;
      if (move?.phase !== 'MUTATING' || !unchangedZoomReturn(await meeting(move.resource), move)) {
        return await flagReview(db, state, error.message);
      }
    }
    await save(db, state, { ...state, loan: { ...state.loan!, warning: 'Zoom return pending verification.' } });
  } finally {
    // Do not unlock a newer run that has already won the receipt CAS.
    await db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=? AND EXISTS(
      SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)`).bind(JSON.stringify({owner:null}), zoomV3SeriesLockKey(state.resource),
      JSON.stringify({owner:state.key}), state.key, JSON.stringify(state)).run();
  }
}

/** Cancel commits before this runs. Only a durable loan for the exact cancelled
 * Extra is eligible; permanent completed-Regular reuse is left untouched.
 * The Worker still retries the same receipt if immediate return is unavailable. */
export async function returnCancelledExtraLoan(db: ApplicationDatabase, lessonId: string) {
  const row = await db.prepare(`SELECT b.id AS booking_id,a.account_id,a.metadata FROM zoom_booking_requests b
    JOIN lesson_instances li ON li.id=b.approved_lesson_id AND li.class_id=b.class_id AND li.type='EXTRA'
    JOIN audit_logs a ON a.id='zoom-extra-move:'||b.id
    WHERE li.id=? AND li.status='CANCELLED' AND b.lesson_type='EXTRA' AND b.provider_meeting_kind='RECURRING'
      AND a.action='ZOOM_EXTRA_LOAN'`).bind(lessonId).first<Row>();
  if (!row) return;
  const state = JSON.parse(String(row.metadata)) as Receipt;
  if (state.lessonId !== lessonId || state.bookingId !== row.booking_id || state.key !== receiptKey(row.booking_id)
    || state.kind !== 'EXTRA' || state.phase !== 'PUBLISHED' || !state.loan) return blocked('The cancelled Extra loan receipt does not match this lesson.');
  await processReturn(db, state, String(row.account_id));
}

const localStamp = (value: Schedule) => value.startTime.slice(0, 16).replace('T', ' ');

// The route only exposes these fields to Main Admin. Never return a provider receipt or join URL.
export async function extraLoanNotices(db: ApplicationDatabase) {
  const rows = await db.prepare(`SELECT a.metadata,c.name FROM audit_logs a
    JOIN zoom_booking_requests b ON a.id='zoom-extra-move:'||b.id JOIN classes c ON c.id=b.class_id
    WHERE b.lesson_type='EXTRA' AND a.action IN ('ZOOM_EXTRA_LOAN','ZOOM_EXTRA_REVIEW') ORDER BY a.action DESC,b.lesson_date,b.start_time`).all<Row>();
  // Routine lending and a return that Zoom has not confirmed yet are handled automatically and stay off the
  // screen. Only a loan that needs a person is listed: one under review, or a return that had to be sent again.
  const needsPerson = (loan: Loan) => loan.status === 'NEEDS_REVIEW' || (Boolean(loan.warning) && (loan.attempt ?? 1) >= 2);
  return rows.results.filter(row => needsPerson((JSON.parse(String(row.metadata)) as Receipt).loan!)).map(row => {
    const state: Receipt = JSON.parse(String(row.metadata));
    const loan = state.loan!;
    const message = loan.status === 'NEEDS_REVIEW' ? 'Check the original Zoom meeting before class. ' + loan.warning
      : loan.warning ?? (loan.status === 'BORROWING' ? 'Waiting for Zoom verification.' : 'Zoom occurrence lent to Extra. Automatic return pending.');
    return { bookingId: state.bookingId, className: row.name, regular: localStamp(state.before),
      extra: localStamp(state.after), message, warning: Boolean(loan.warning) };
  });
}
