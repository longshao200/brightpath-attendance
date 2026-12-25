// Provider-only state machine. Persistence uses durable compare-and-swap receipts.
// A lost mutation response is reconciled by GET; it never authorizes another write.
import { zoomMeetingJoinUrl } from './zoom-schedule-projection.mjs';

export class ZoomV3Blocked extends Error {
  constructor(reason) { super(reason); this.code = 'ZOOM_V3_BLOCKED'; }
}
const block = reason => { throw new ZoomV3Blocked(reason); };
const active = row => !['deleted', 'cancelled'].includes(String(row.status ?? '').toLowerCase());
const stamp = row => [String(row.occurrence_id), Date.parse(row.start_time), Number(row.duration), String(row.status ?? 'available')];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A verified restored type-2 meeting is the entire single lesson resource. It
// has no provider occurrence selector; never infer this from a missing ID.
const occurrences = (meeting, resource) => resource.meetingType === 2
  ? [{occurrence_id:'',start_time:meeting.start_time,duration:meeting.duration,status:meeting.status}]
  : meeting.occurrences;
export const zoomOccurrenceRows = (meeting, resource) => occurrences(meeting, resource);
const siblings = (meeting, id, resource) => occurrences(meeting, resource).filter(row => String(row.occurrence_id) !== id).map(stamp).sort((a,b) => String(a[0]).localeCompare(String(b[0])));
function identity(meeting, resource) {
  if (!meeting || !active(meeting) || String(meeting.id) !== resource.meetingId || meeting.host_id !== resource.hostId || meeting.type !== (resource.meetingType ?? 8)
    || !zoomMeetingJoinUrl(meeting.join_url) || meeting.join_url !== resource.joinUrl) block('Original account, meeting, host, link or occurrence evidence is unverified.');
  if(resource.meetingType === 2) {
    if(resource.occurrenceId !== '' || meeting.recurrence || meeting.occurrences?.length) block('Restored one-off identity is inconsistent.');
  } else if(!Array.isArray(meeting.occurrences)
    || !meeting.occurrences.every(row => row.occurrence_id && Number.isFinite(Date.parse(row.start_time)) && Number(row.duration) > 0)
    || new Set(meeting.occurrences.map(row => row.occurrence_id)).size !== meeting.occurrences.length) block('Original occurrence evidence is unverified.');
}
function at(row, schedule) {
  return active(row) && Date.parse(row.start_time) === Date.parse(schedule.startTime) && Number(row.duration) === schedule.duration;
}
export function captureZoomOccurrence(meeting, resource, schedule, occurrenceId) {
  identity(meeting, resource);
  const targets = occurrences(meeting, resource).filter(row => at(row, schedule) && (!occurrenceId || row.occurrence_id === occurrenceId));
  if (targets.length !== 1) block('The exact eligible occurrence is missing or ambiguous.');
  return { ...resource, occurrenceId: targets[0].occurrence_id };
}
// Zoom gives lessons new occurrence IDs when the weekly series changes, so a saved ID can be gone while the
// lesson still stands at its exact time. Only then is the lesson found by its time, and it must be the only one
// there. A saved ID that Zoom still knows (moved or deleted) is never replaced by another.
export function locateZoomOccurrence(meeting, resource, schedule, occurrenceId) {
  identity(meeting, resource);
  const known = occurrences(meeting, resource).some(row => String(row.occurrence_id) === occurrenceId);
  return captureZoomOccurrence(meeting, resource, schedule, known ? occurrenceId : undefined);
}
export async function runZoomOccurrenceV3(state, io) {
  let resource = state.resource;
  let meeting = await io.get(resource);
  const deletedOneOff = () => resource.meetingType === 2 && state.kind === 'CANCEL' && !meeting;
  if(deletedOneOff() && ['MUTATING','VERIFIED'].includes(state.phase)) {
    if(!await io.guard()) block('Cancelled one-off publication is blocked by changed local state.');
    return state.phase === 'VERIFIED' ? state : io.save(state,{...state,phase:'VERIFIED',verifiedOccurrenceId:''});
  }
  identity(meeting, resource);
  if (state.phase === 'PREPARED') {
    // `io.relocate`: the caller accepts the lesson under a new occurrence ID. An Extra loan does not (its claim names the ID).
    const target = (io.relocate ? locateZoomOccurrence : captureZoomOccurrence)(meeting, resource, state.before, resource.occurrenceId);
    if (!io.relocate && target.occurrenceId !== resource.occurrenceId) block('Original occurrence changed.');
    if (!await io.guard()) block('The saved lesson, permissions, Attendance or mapping changed.');
    resource = target;
    state = await io.save(state, { ...state, resource, phase: 'MUTATING', parent: {topic:meeting.topic,timezone:meeting.timezone,recurrence:meeting.recurrence}, siblings: siblings(meeting, resource.occurrenceId, resource) });
    // CAS above is the sole authorization to mutate. Even an HTTP error may
    // mean success, so always reconcile against an authoritative provider GET.
    try { await io.mutate(resource, state.after); } catch { /* retain uncertain receipt */ }
    meeting = await io.get(resource);
    if(deletedOneOff()) {
      if(!await io.guard()) block('Cancelled one-off publication is blocked by changed local state.');
      return io.save(state,{...state,phase:'VERIFIED',verifiedOccurrenceId:''});
    }
    identity(meeting, resource);
  }
  if (state.phase === 'MUTATING' || state.phase === 'VERIFIED') {
    if (!same({topic:meeting.topic,timezone:meeting.timezone,recurrence:meeting.recurrence},state.parent)) block('Parent recurrence, topic or timezone changed.');
    let occurrenceId = resource.occurrenceId;
    if (state.kind === 'CANCEL') {
      if (occurrences(meeting,resource).some(row => row.occurrence_id === occurrenceId && active(row))) block('Exact cancellation is unconfirmed. Retry verification; no second DELETE was submitted.');
      // Zoom may retain a deleted target as a tombstone.
      if (!same(siblings(meeting, occurrenceId, resource), state.siblings)) block('A sibling occurrence changed. Publication is blocked.');
    } else {
      const targets = occurrences(meeting,resource).filter(row => at(row, state.after));
      if (targets.length !== 1) block('Original-link occurrence PATCH is unverified. No new meeting was created.');
      const target = targets[0];
      occurrenceId = target.occurrence_id;
      if (occurrenceId !== resource.occurrenceId && occurrences(meeting,resource).some(row => row.occurrence_id === resource.occurrenceId)) block('Old occurrence still exists after identifier change.');
      if (!same(siblings(meeting, occurrenceId, resource), state.siblings)) block('A sibling occurrence changed. Publication is blocked.');
    }
    if (!await io.guard()) block('Provider result is retained; local state changed before publication.');
    if (state.phase === 'VERIFIED') {
      if (state.verifiedOccurrenceId !== occurrenceId) block('Verified occurrence identity changed again.');
      return state;
    }
    return io.save(state, { ...state, phase: 'VERIFIED', verifiedOccurrenceId: occurrenceId });
  }
  block('Unsupported occurrence operation phase.');
}

// A return can only be retried after a fresh GET proves the entire last pre-image.
export function unchangedZoomReturn(meeting, move) {
  if (move.kind !== 'EXTRA_RESTORE' || move.phase !== 'MUTATING') return false;
  const { resource } = move;
  identity(meeting, resource);
  return same({topic:meeting.topic,timezone:meeting.timezone,recurrence:meeting.recurrence}, move.parent)
    && same(siblings(meeting, resource.occurrenceId, resource), move.siblings)
    && occurrences(meeting, resource).filter(row => at(row, move.before)).length === 1
    && occurrences(meeting, resource).some(row => at(row, move.before) && row.occurrence_id === resource.occurrenceId)
    && !occurrences(meeting, resource).some(row => active(row) && Date.parse(row.start_time) === Date.parse(move.after.startTime));
}
