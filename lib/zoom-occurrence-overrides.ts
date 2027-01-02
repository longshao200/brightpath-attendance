import type { ApplicationDatabase } from "@/lib/database";
import { deleteZoomMeetingOccurrence, getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { isZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import { deletedDates, planOccurrenceWork, workWindow } from "@/lib/zoom-shared-meeting.mjs";
import { zoomSeriesReferenceSql } from "@/lib/zoom-slot-reference.mjs";

type Row = Record<string, unknown>;
export type SharedSlotSpec = { slotId?: string; weekday: number; time: string; duration: number; startDate: string; endDate: string | null; was?: Array<[string, number]> };
export type OverrideSpec = { time: string; duration: number; dates: string[]; slots: SharedSlotSpec[]; strays?: string[]; moved?: Record<string, Array<[string, number]>>;
  /** Start (ms) and minutes of each Extra and Replacement on the meeting. */
  kept?: Array<[number, number]> };
/** Saved after each successful run of a shared meeting (save or worker). */
export type OverrideState = OverrideSpec & {
  classId: string; account: string; meetingId: string; hostId: string; anchorId?: string; through: string | null;
  /** The series holds every lesson (at most fifty), not one part of them. */
  whole?: boolean;
  done: string[]; skipped: string[]; deleted: string[]; checkedAt?: string | null; nextAttemptAt?: string | null;
};

export const OVERRIDE_ACTION = "ZOOM_OCCURRENCE_OVERRIDE";
export const overrideKey = (account: string, meetingId: string) => `zoom-occurrence-override:${account}:${meetingId}`;
const RETRY_MINUTES = 15;
const RECHECK_HOURS = 12;
/** The save does the next five tasks; the worker does the rest, five per run. */
export const SAVE_WINDOW = 5, BATCH = 5;

type WorkStep = { window: string[]; tasks: Array<{ kind: "move" | "delete"; date: string; occurrenceId: string; startTime?: string; duration?: number }>; done: string[]; skipped: string[] };

/** Run at most `batch` single-occurrence tasks among the next `size` dates
 * (move to the slot's time, or delete a date whose slot does not run), then
 * read Zoom back: every task run must now show as done. Returns what Zoom
 * shows afterwards. Caller holds the meeting's lock. */
/** Thrown when the class changed while the worker held a stale plan. It
 * carries the dates already deleted, so they are not forgotten. */
export class StaleOverrideWork extends Error {
  constructor(readonly deleted: string[]) { super("zoom_occurrence_override_stale"); }
}

export async function alignOccurrenceOverrides(account: ZoomProviderAccountKey, token: string, meetingId: number, spec: OverrideSpec, now: number, onRequest: () => void,
  size = SAVE_WINDOW, batch = BATCH, stillValid?: () => Promise<boolean>) {
  // Nothing to move or delete (one time, no gaps): no read is needed.
  if (!workWindow(spec, now, size).length) return { done: [] as string[], skipped: [] as string[], deleted: [] as string[], remaining: 0 };
  onRequest();
  let meeting = (await getZoomMeeting(account, token, meetingId)).data;
  const step = planOccurrenceWork(meeting, spec, now, size) as WorkStep, todo = step.tasks.slice(0, batch);
  const deleted: string[] = [];
  for (const task of todo) {
    // A teacher may save a new schedule at any moment: never act on an old plan.
    if (stillValid && !await stillValid()) throw new StaleOverrideWork(deleted);
    onRequest();
    if (task.kind === "move") await patchZoomMeetingOccurrence(account, token, meetingId, task.occurrenceId, { startTime: String(task.startTime), duration: Number(task.duration) });
    // A delete whose occurrence is already gone (or whose response was lost) is
    // settled by the read-back below, not by the response.
    else {
      await deleteZoomMeetingOccurrence(account, token, meetingId, task.occurrenceId).catch(() => undefined);
      deleted.push(task.date);
    }
  }
  let result = step;
  if (todo.length) {
    onRequest();
    meeting = (await getZoomMeeting(account, token, meetingId)).data;
    result = planOccurrenceWork(meeting, spec, now, size) as WorkStep;
    if (todo.some(task => !result.done.includes(task.date))) throw new Error("zoom_occurrence_override_unverified");
  }
  return { done: result.done, skipped: result.skipped, deleted: deletedDates(spec, result.done) as string[], remaining: result.tasks.length };
}

const minutesBetween = (start: unknown, end: unknown) =>
  (Date.parse(`2026-01-01T${String(end).slice(0, 5)}:00Z`) - Date.parse(`2026-01-01T${String(start).slice(0, 5)}:00Z`)) / 60000;

/** The saved state still describes the class exactly: the same ACTIVE member
 * slots of this meeting, with the same weekday, time and dates. Any edit is
 * left to the next save, which re-plans the whole meeting. */
async function stillCurrent(db: ApplicationDatabase, state: OverrideState) {
  const linked = await db.prepare(`SELECT 1 FROM zoom_class_mappings m JOIN classes c ON c.id=m.class_id
    WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.zoom_host_id=? AND m.disposition='LINKED' AND c.status='ACTIVE'`)
    .bind(state.classId, state.account, state.meetingId, state.hostId).first();
  if (!linked) return false;
  const members = (await db.prepare(`SELECT ws.id,ws.weekday,ws.start_time,ws.end_time,ws.start_date,ws.end_date,pm.external_resource_id,pm.status FROM class_weekly_slots ws
    JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND pm.provider_account_key=?
      AND (pm.external_resource_id=? OR ${zoomSeriesReferenceSql('pm.external_resource_id', '?', 'ws.id')})`)
    .bind(state.classId, state.account, state.meetingId, state.meetingId).all<Row>()).results;
  if (members.length !== state.slots.length) return false;
  return state.slots.every(own => {
    const slot = members.find(row => String(row.id) === own.slotId);
    return Boolean(slot) && slot?.status === "ACTIVE" && Number(slot.weekday) === own.weekday
      && String(slot.start_time).slice(0, 5) === own.time && minutesBetween(slot.start_time, slot.end_time) === own.duration
      && String(slot.start_date).slice(0, 10) === own.startDate && (String(slot.end_date ?? "").slice(0, 10) || null) === own.endDate;
  });
}

/** Worker step (every minute): finish the single-occurrence work of each
 * shared meeting, five tasks per run. Only a meeting with a date not yet
 * handled is read from Zoom, so once a meeting is done a minute makes no
 * request. Skipped dates (cancelled, borrowed by an Extra) are re-read every
 * 12 hours. */
export async function maintainZoomOccurrenceOverrides(db: ApplicationDatabase, now = Date.now()) {
  const rows = (await db.prepare("SELECT id,account_id,metadata FROM audit_logs WHERE action=?").bind(OVERRIDE_ACTION).all<Row>()).results;
  for (const row of rows) {
    const raw = String(row.metadata);
    let state: OverrideState;
    try { state = JSON.parse(raw); } catch { continue; }
    if (!isZoomProviderAccountKey(state.account) || !/^\d+$/.test(String(state.meetingId)) || !Array.isArray(state.slots)) continue;
    if (state.nextAttemptAt && Date.parse(state.nextAttemptAt) > now) continue;
    const remaining: string[] = workWindow(state, now, Infinity);
    const handled = new Set([...(state.done ?? []), ...(state.skipped ?? [])]);
    const recheck = remaining.some(date => state.skipped?.includes(date))
      && (!state.checkedAt || Date.parse(state.checkedAt) < now - RECHECK_HOURS * 3600000);
    if (remaining.every(date => handled.has(date)) && !recheck) continue;
    if (!await stillCurrent(db, state)) continue;
    const actor = row.account_id === null || row.account_id === undefined ? null : String(row.account_id);
    const lockKey = `zoom-v3-lock:${state.account}:${state.meetingId}`, owner = JSON.stringify({ owner: crypto.randomUUID() }), unlocked = JSON.stringify({ owner: null });
    const [, claimed] = await db.batch([
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','ZOOM_SERIES',?,?) ON CONFLICT(id) DO NOTHING").bind(lockKey, actor, state.meetingId, owner),
      db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND (metadata=? OR metadata=?)").bind(owner, lockKey, owner, unlocked),
    ]);
    if (Number(claimed.meta.changes) !== 1) continue;
    // Checked again under the lock: a save may have rewritten the state or the
    // slots between the first check and the claim. Its new plan wins.
    const unchanged = async () => {
      const current = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(String(row.id), OVERRIDE_ACTION).first<Row>();
      return String(current?.metadata) === raw && await stillCurrent(db, state);
    };
    let next: OverrideState | null;
    try {
      if (!await unchanged()) continue;
      const token = await getZoomAccessToken(state.account);
      const result = await alignOccurrenceOverrides(state.account, token, Number(state.meetingId), state, now, () => {}, Infinity, BATCH, unchanged);
      // Zoom's own read is the truth for every remaining date.
      next = { ...state, done: result.done, skipped: result.skipped, deleted: [...new Set([...(state.deleted ?? []), ...result.deleted])].filter(date => date >= new Date(now + 8 * 3600000).toISOString().slice(0, 10)).sort(),
        checkedAt: new Date(now).toISOString(), nextAttemptAt: null };
    } catch (error) {
      if (error instanceof StaleOverrideWork) {
        // Stop at once and record only what was deleted, so the next save can
        // bring those days back; the waiting save then plans from the new slots.
        console.info("zoom_occurrence_override_superseded", { meeting_id: state.meetingId });
        next = error.deleted.length ? { ...state, deleted: [...new Set([...(state.deleted ?? []), ...error.deleted])].sort() } : null;
      } else {
        console.warn("zoom_occurrence_override_pending", { meeting_id: state.meetingId });
        next = { ...state, nextAttemptAt: new Date(now + RETRY_MINUTES * 60000).toISOString() };
      }
    } finally {
      await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(unlocked, lockKey, owner).run();
    }
    if (!next) continue;
    // A save that rewrote the state meanwhile wins.
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?").bind(JSON.stringify(next), String(row.id), OVERRIDE_ACTION, raw).run();
  }
}
