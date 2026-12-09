import { isZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import type { ApplicationDatabase } from '@/lib/database';
import { captureZoomOccurrence, runZoomOccurrenceV3, ZoomV3Blocked } from '@/lib/zoom-occurrence-v3.mjs';
import { getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, type ZoomProviderAccountKey } from '@/lib/zoom-api';
import { lock as lockZoomV3Series, lockKey as zoomV3SeriesLockKey, zoomV3ExtraTimeBusy, zoomV3Schedule } from '@/lib/zoom-lifecycle-v3';
import { validateZoomBookingInput } from '@/lib/zoom-scheduling.mjs';

type Row = Record<string, unknown>;
type Series = { slotId: string | null; account: ZoomProviderAccountKey; meetingId: string; hostId: string };
type Resource = Series & { occurrenceId: string; joinUrl: string };
type Schedule = ReturnType<typeof zoomV3Schedule>;
type Approval = { series: Series; classId: unknown; teacherId: unknown; target: Schedule; lessonId?: string };
type Receipt = {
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

export async function resolveExtraZoomSeries(db: ApplicationDatabase, classId: string, selectedSlotId?: string): Promise<Series> {
  const { results: slots } = await db.prepare("SELECT id,platform_type FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE'").bind(classId).all<Row>();
  const zoomSlots = slots.filter(slot => slot.platform_type === 'ZOOM' && (!selectedSlotId || slot.id === selectedSlotId));
  if ((slots.length || selectedSlotId) && zoomSlots.length !== 1) {
    return blocked('Select one active Zoom Weekly Slot for the Extra lesson.');
  }
  const slotId = zoomSlots.length ? String(zoomSlots[0].id) : null;
  const { results: mappings } = slotId
    ? await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id
        FROM class_slot_provider_mappings pm JOIN zoom_class_mappings m ON m.class_id=? AND m.provider_account_key=pm.provider_account_key
        AND ((m.class_slot_id=pm.slot_id AND m.zoom_meeting_id=pm.external_resource_id)
          OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||pm.slot_id)
        WHERE pm.slot_id=? AND pm.provider='ZOOM' AND pm.status='ACTIVE' AND m.disposition='LINKED'`).bind(classId, slotId).all<Row>()
    : await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id FROM zoom_class_mappings m
        JOIN classes c ON c.id=m.class_id AND c.platform_type='ZOOM'
        WHERE m.class_id=? AND m.class_slot_id IS NULL AND m.disposition='LINKED'`).bind(classId).all<Row>();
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
      .bind(approvalKey(booking.id), actorId, JSON.stringify({ series, classId: booking.class_id, teacherId: booking.teacher_id, target: schedule(booking), lessonId }), booking.id, series.account, actorId),
    db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type)
      SELECT ?,class_id,?,teacher_id,'EXTRA','ACTIVE',lesson_date,start_time,end_time,notes,calendar_sync_enabled,'ZOOM' FROM zoom_booking_requests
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

const eligibleSource = `li.class_id=? AND (li.class_slot_id=? OR (li.class_slot_id IS NULL AND CAST(? AS TEXT) IS NULL))
  AND li.type='REGULAR' AND li.status='COMPLETED'
  AND EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.class_id=li.class_id AND ats.status='CLOSED')
  AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='OPEN')
  AND NOT EXISTS (SELECT 1 FROM lesson_instances repl WHERE repl.replaces_lesson_id=li.id AND repl.status<>'CANCELLED')
  AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests req WHERE req.lesson_type='REPLACEMENT' AND req.status='PENDING'
    AND (req.original_lesson_id=li.id OR (req.original_lesson_id IS NULL AND req.class_id=li.class_id AND req.original_occurrence_date=li.lesson_date)))
  AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-restored-provider:'||li.id)`;
const sourceParams = (booking: Row, series: Series) => [booking.class_id, series.slotId, series.slotId];

async function meeting(resource: Series) {
  const token = await getZoomAccessToken(resource.account);
  return (await getZoomMeeting(resource.account, token, Number(resource.meetingId), { showPreviousOccurrences: true })).data;
}

async function findSource(db: ApplicationDatabase, booking: Row, series: Series) {
  const { results } = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE ${eligibleSource}
    AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-extra-source:'||li.id)
    ORDER BY li.lesson_date DESC, li.start_time DESC`).bind(...sourceParams(booking, series)).all<Row>();
  if (!results.length) return null;

  const provider = await meeting(series);
  for (const source of results) {
    const before = schedule(source);
    if (results.some(other => other.id !== source.id && same(schedule(other), before))) {
      return blocked('Multiple completed Regular lessons share this exact Weekly Slot and time. Review their lesson identities.');
    }
    const previous = await read<{ resource: Resource; cancelled: boolean; softCancelled?: boolean }>(db, `zoom-v3-resource:${String(source.id)}`);
    if (previous && (previous.cancelled || previous.softCancelled || previous.resource.account !== series.account
      || previous.resource.meetingId !== series.meetingId || previous.resource.hostId !== series.hostId || !previous.resource.occurrenceId)) continue;
    const exact = (provider.occurrences ?? []).filter(row => typeof row.start_time === 'string' && Date.parse(row.start_time) === Date.parse(before.startTime)
      && Number(row.duration) === before.duration && !['deleted', 'cancelled'].includes(String(row.status).toLowerCase()));
    if (exact.length === 0) continue;
    const resource: Resource = captureZoomOccurrence(provider, { ...series, joinUrl: provider.join_url }, before, previous?.resource.occurrenceId ?? "");
    if (!await read(db, occurrenceClaimKey(resource))) return { source, before, resource };
  }
  return blocked('No completed Regular lesson has an exact available occurrence in this Zoom series. Review the historical provider occurrences.');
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
  const source = await db.prepare(`SELECT li.* FROM lesson_instances li WHERE li.id=? AND ${eligibleSource}`)
    .bind(state.sourceId, ...sourceParams(booking, resource)).first<Row>();
  const currentBooking = await db.prepare(`SELECT b.* FROM zoom_booking_requests b
    WHERE id=? AND ${activeApproval}
    AND EXISTS(SELECT 1 FROM classes c WHERE c.id=b.class_id AND c.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id AND t.status='ACTIVE'
      WHERE ct.class_id=b.class_id AND ct.teacher_id=b.teacher_id)`).bind(booking.id).first<Row>();
  return Boolean(source && same(schedule(source), state.before) && currentBooking
    && currentBooking.class_id === booking.class_id && currentBooking.teacher_id === booking.teacher_id
    && currentBooking.provider_account_key === resource.account && same(schedule(currentBooking), state.after)
    && await read(db, claimKey(state.sourceId)) === state.key
    && await read(db, occurrenceClaimKey(resource)) === state.key);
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
  if ((!state || state.phase === 'PREPARED') && Date.parse(after.startTime) <= Date.now()) {
    return blocked('The approved Extra time has passed. Schedule a new Extra for a future time.');
  }
  if (!state) {
    const current = await resolveExtraZoomSeries(db, String(booking.class_id), series.slotId ?? undefined);
    if (!same(current, series)) return blocked('The approved Weekly Slot mapping changed. Review the Class Zoom mapping.');
    const selected = await findSource(db, booking, series);
    if (!selected) return null;
    const initial: Receipt = { key, kind: 'EXTRA', phase: 'PREPARED', bookingId, lessonId: approval.lessonId ?? crypto.randomUUID(),
      sourceId: String(selected.source.id), resource: selected.resource, before: selected.before, after };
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
          SELECT ?,?,'ZOOM_EXTRA_MOVE','ZOOM_BOOKING',?,? WHERE NOT EXISTS(SELECT 1 FROM audit_logs WHERE id IN (?,?))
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
  state = (await read<Receipt>(db, key))!;
  if (state.phase === 'PUBLISHED') {
    await releasePreparedLock(db, state);
    return null;
  }
  try {
    const prepared = state;
    const verified: Receipt = await runZoomOccurrenceV3(state, {
      get: meeting,
      save: (before: Receipt, after: Receipt) => save(db, before, after),
      guard: async () => await stillEligible(db, booking, prepared)
        && !await zoomV3ExtraTimeBusy(db, booking, prepared.resource.account),
      mutate: async (resource: Resource, target: Schedule) => {
        const token = await getZoomAccessToken(resource.account);
        await patchZoomMeetingOccurrence(resource.account, token, Number(resource.meetingId), resource.occurrenceId, target);
      },
    });
    await publish(db, booking, verified);
    return { bookingId, classId: String(booking.class_id), lessonId: verified.lessonId, joinUrl: verified.resource.joinUrl };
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
      AND EXISTS(SELECT 1 FROM lesson_instances li WHERE li.id=? AND ${eligibleSource}) THEN action ELSE NULL END WHERE id=?`)
      .bind(booking.id, state.sourceId, ...sourceParams(booking, resource), state.key),
    // Approval already created this lesson. Only a legacy approval without a lesson row inserts it here.
    db.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,reason,calendar_sync_enabled,platform_type)
      SELECT ?,class_id,?,teacher_id,'EXTRA','ACTIVE',lesson_date,start_time,end_time,notes,calendar_sync_enabled,'ZOOM' FROM zoom_booking_requests
      WHERE id=? AND NOT EXISTS(SELECT 1 FROM lesson_instances WHERE id=?)`)
      .bind(state.lessonId, resource.slotId, booking.id, state.lessonId),
    db.prepare("UPDATE zoom_booking_requests SET provider_meeting_id=?,provider_status='BOOKED',approved_lesson_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .bind(resource.meetingId, state.lessonId, booking.id),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=?").bind(JSON.stringify({ ...state, phase: 'PUBLISHED' }), state.key),
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?")
      .bind(JSON.stringify({ owner: null }), zoomV3SeriesLockKey(resource), JSON.stringify({ owner: state.key })),
  ]);
}

export async function extraZoomMeetingResource(db: ApplicationDatabase, booking: Row, lessonId: string) {
  const state = await read<Receipt>(db, receiptKey(booking.id));
  if (state?.phase !== 'PUBLISHED' || state.lessonId !== lessonId || !state.verifiedOccurrenceId
    || state.resource.account !== booking.provider_account_key || state.resource.meetingId !== booking.zoom_meeting_id
    || !same(state.after, schedule(booking))) return null;
  const provider = await meeting(state.resource);
  captureZoomOccurrence(provider, state.resource, state.after, state.verifiedOccurrenceId);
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
  if (!state || state.phase !== 'PUBLISHED' || state.kind !== 'EXTRA' || state.bookingId !== booking.id
    || state.lessonId !== lesson.id || !state.verifiedOccurrenceId) {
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
export function recurringExtraCommitGuard(extra: RecurringExtra) {
  const { booking, state } = extra;
  return {
    sql: `EXISTS(SELECT 1 FROM audit_logs lk WHERE lk.id=? AND lk.metadata=?)
      AND EXISTS(SELECT 1 FROM audit_logs rc WHERE rc.id=? AND rc.metadata=?)
      AND EXISTS(SELECT 1 FROM zoom_booking_requests zb WHERE zb.id=? AND zb.approved_lesson_id=? AND zb.lesson_type='EXTRA' AND zb.provider_meeting_kind='RECURRING'
        AND zb.status='BOOKED' AND zb.provider_status='BOOKED' AND zb.provider_account_key=? AND CAST(zb.provider_meeting_id AS TEXT)=? AND zb.class_id=? AND zb.teacher_id=?)`,
    values: [
      zoomV3SeriesLockKey(state.resource), JSON.stringify({ owner: `zoom-extra-soft:${String(booking.approved_lesson_id)}` }),
      state.key, JSON.stringify(state),
      booking.id, booking.approved_lesson_id, state.resource.account, state.resource.meetingId, booking.class_id, booking.teacher_id,
    ],
  };
}

/** Read-only provider check (GET only) that the exact moved occurrence still exists at the saved schedule. */
export async function verifyRecurringExtraProvider(db: ApplicationDatabase, identity: Extract<RecurringExtraIdentity, { kind: 'OK' }>) {
  const { state, booking } = identity;
  const current = await resolveExtraZoomSeries(db, String(booking.class_id), state.resource.slotId ?? undefined);
  if (!same(current, { slotId: state.resource.slotId, account: state.resource.account, meetingId: state.resource.meetingId, hostId: state.resource.hostId })) {
    return blocked('The Class Zoom mapping changed since this Extra was published.');
  }
  const provider = await meeting(state.resource);
  captureZoomOccurrence(provider, state.resource, state.after, state.verifiedOccurrenceId);
}

export async function processApprovedZoomExtras(
  db: ApplicationDatabase,
  published: (result: NonNullable<Awaited<ReturnType<typeof processExtraZoomBooking>>>) => Promise<void>,
) {
  // The earliest Extra gets the first eligible source. A request whose date is long past and that never
  // started a provider receipt can no longer be processed; it must not starve later requests.
  const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const { results } = await db.prepare(`SELECT id FROM zoom_booking_requests z WHERE ${activeApproval}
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
