import type { ApplicationDatabase } from "@/lib/database";
import { getZoomAccessToken, getZoomMeeting, patchZoomMeetingOccurrence, type ZoomProviderAccountKey } from "@/lib/zoom-api";
import { isZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import { overrideWindow, planOccurrenceOverrides } from "@/lib/zoom-slot-reconciliation.mjs";

type Row = Record<string, unknown>;
export type OverrideSpec = {
  time: string; duration: number; dates: string[];
  overrides: Array<{ slotId?: string; weekday: number; time: string; duration: number }>;
};
export type OverrideState = OverrideSpec & {
  classId: string; account: string; meetingId: string; hostId: string; aligned: string[]; nextAttemptAt?: string | null;
};

export const OVERRIDE_ACTION = "ZOOM_OCCURRENCE_OVERRIDE";
export const overrideKey = (account: string, meetingId: string) => `zoom-occurrence-override:${account}:${meetingId}`;
const RETRY_MINUTES = 15;

/** Move the next window of override occurrences to their slot's own time, then
 * read Zoom back: every planned move must now show as aligned. Returns the dates
 * that are aligned. Caller holds the meeting's lock. */
export async function alignOccurrenceOverrides(account: ZoomProviderAccountKey, token: string, meetingId: number, spec: OverrideSpec, now: number, onRequest: () => void) {
  onRequest();
  let meeting = (await getZoomMeeting(account, token, meetingId)).data;
  const step = planOccurrenceOverrides(meeting, spec, now);
  for (const task of step.tasks) {
    onRequest();
    await patchZoomMeetingOccurrence(account, token, meetingId, task.occurrenceId, { startTime: task.startTime, duration: task.duration });
  }
  if (step.tasks.length) {
    onRequest();
    meeting = (await getZoomMeeting(account, token, meetingId)).data;
    const after = planOccurrenceOverrides(meeting, spec, now);
    if (after.tasks.length || step.tasks.some(task => !after.aligned.includes(task.date))) throw new Error("zoom_occurrence_override_unverified");
    return after.aligned;
  }
  return step.aligned;
}

const same = (a: unknown, b: unknown) => String(a ?? "").slice(0, 5) === String(b ?? "").slice(0, 5);
const minutesBetween = (start: unknown, end: unknown) =>
  (Date.parse(`2026-01-01T${String(end).slice(0, 5)}:00Z`) - Date.parse(`2026-01-01T${String(start).slice(0, 5)}:00Z`)) / 60000;

/** The saved state still describes the class: every override slot is ACTIVE at
 * the recorded weekday and time, and is a verified member of this meeting. */
async function stillCurrent(db: ApplicationDatabase, state: OverrideState) {
  const linked = await db.prepare(`SELECT 1 FROM zoom_class_mappings m JOIN classes c ON c.id=m.class_id
    WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.zoom_host_id=? AND m.disposition='LINKED' AND c.status='ACTIVE'`)
    .bind(state.classId, state.account, state.meetingId, state.hostId).first();
  if (!linked) return false;
  for (const own of state.overrides) {
    if (!own.slotId) return false;
    const slot = await db.prepare(`SELECT ws.weekday,ws.start_time,ws.end_time,pm.external_resource_id,pm.status FROM class_weekly_slots ws
      JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
      WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND pm.provider_account_key=?`)
      .bind(own.slotId, state.classId, state.account).first<Row>();
    if (!slot || Number(slot.weekday) !== own.weekday || !same(slot.start_time, own.time)
      || minutesBetween(slot.start_time, slot.end_time) !== own.duration
      || slot.external_resource_id !== `zoom-series:${state.meetingId}:slot:${own.slotId}` || slot.status !== "ACTIVE") return false;
  }
  return true;
}

/** Worker step (every minute): keep the next five override occurrences of each
 * shared meeting at their slot's own time. Only a meeting whose window has a
 * date not yet aligned is read from Zoom, so a normal minute makes no request. */
export async function maintainZoomOccurrenceOverrides(db: ApplicationDatabase, now = Date.now()) {
  const rows = (await db.prepare("SELECT id,account_id,metadata FROM audit_logs WHERE action=?").bind(OVERRIDE_ACTION).all<Row>()).results;
  for (const row of rows) {
    const raw = String(row.metadata);
    let state: OverrideState;
    try { state = JSON.parse(raw); } catch { continue; }
    if (!isZoomProviderAccountKey(state.account) || !/^\d+$/.test(String(state.meetingId))) continue;
    if (state.nextAttemptAt && Date.parse(state.nextAttemptAt) > now) continue;
    const window = overrideWindow(state, now);
    if (window.every((date: string) => state.aligned.includes(date))) continue;
    if (!await stillCurrent(db, state)) continue;
    const actor = row.account_id === null || row.account_id === undefined ? null : String(row.account_id);
    const lockKey = `zoom-v3-lock:${state.account}:${state.meetingId}`, owner = JSON.stringify({ owner: crypto.randomUUID() }), unlocked = JSON.stringify({ owner: null });
    const [, claimed] = await db.batch([
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','ZOOM_SERIES',?,?) ON CONFLICT(id) DO NOTHING").bind(lockKey, actor, state.meetingId, owner),
      db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND (metadata=? OR metadata=?)").bind(owner, lockKey, owner, unlocked),
    ]);
    if (Number(claimed.meta.changes) !== 1) continue;
    let next: OverrideState;
    try {
      const token = await getZoomAccessToken(state.account);
      const aligned = await alignOccurrenceOverrides(state.account, token, Number(state.meetingId), state, now, () => {});
      const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
      next = { ...state, aligned: [...new Set([...state.aligned, ...aligned])].filter(date => date >= today).sort(), nextAttemptAt: null };
    } catch {
      console.warn("zoom_occurrence_override_pending", { meeting_id: state.meetingId });
      next = { ...state, nextAttemptAt: new Date(now + RETRY_MINUTES * 60000).toISOString() };
    } finally {
      await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(unlocked, lockKey, owner).run();
    }
    // A save that rewrote the state meanwhile wins.
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?").bind(JSON.stringify(next), String(row.id), OVERRIDE_ACTION, raw).run();
  }
}
