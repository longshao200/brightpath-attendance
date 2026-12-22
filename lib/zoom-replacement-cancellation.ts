import { isZoomProviderAccountKey, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";
import { savedZoomReplacementHost } from "@/lib/zoom-one-off-booking";
import { getDb } from "@/lib/server-auth";
import { getZoomAccessToken, getZoomMeeting, deleteZoomMeeting, ZoomApiError, type ZoomProviderAccountKey } from "@/lib/zoom-api";

type Row = Record<string, unknown>;

/** The exact Zoom identity and journal key of a Replacement's cancellation (shared with the worker's recovery retry). */
export async function replacementCancellationIdentity(db: ReturnType<typeof getDb>, current: Row) {
  const overrideRow = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${String(current.id)}`).first<Row>();
  const override = overrideRow ? JSON.parse(String(overrideRow.metadata)) as Row : null;
  const bookings = await db.prepare("SELECT id,provider_account_key,provider_meeting_id,provider_status FROM zoom_booking_requests WHERE approved_lesson_id=? AND class_id=? AND provider_meeting_id IS NOT NULL").bind(current.id,current.class_id).all<Row>();
  if (override && !['VERIFIED','CANCELLED'].includes(String(override.phase))) throw new Error('The Replacement meeting identity is still pending verification; cancellation cannot guess its outcome.');
  const booking = bookings.results.length === 1 ? bookings.results[0] : null;
  const account = String(override?.providerAccountKey ?? booking?.provider_account_key ?? '');
  const meetingId = String(override?.meetingId ?? booking?.provider_meeting_id ?? '');
  if (!isZoomProviderAccountKey(account) || !/^\d+$/.test(meetingId) || !Number.isSafeInteger(Number(meetingId)) || Number(meetingId)<=0 || (override && override.classId !== current.class_id)) throw new Error('The exact Replacement account or meeting identity is missing or ambiguous.');
  const key = `zoom-replacement-cancel:${String(current.id)}:${account}:${meetingId}`;
  return {override, booking, account, meetingId, key};
}

/** Only Replacement cancellation uses this journal. A confirmed provider phase
 * survives local activation failure, response loss, refresh and new Workers. */
export async function confirmZoomReplacementCancellation(replacement: Row, actorId: string) {
  const db = getDb();
  const current = await db.prepare("SELECT li.* FROM lesson_instances li JOIN classes c ON c.id=li.class_id AND c.status='ACTIVE' WHERE li.id=? AND li.class_id=? AND li.type='REPLACEMENT' AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('OPEN','CLOSED'))").bind(replacement.id, replacement.class_id).first<Row>();
  if (!current || !['ACTIVE','CANCELLED'].includes(String(current.status)) || ['class_slot_id','teacher_id','lesson_date','start_time','end_time','replaces_lesson_id'].some(field=>String(current[field]??'')!==String(replacement[field]??''))) throw new Error('The exact Replacement changed; refresh before retrying cancellation.');
  const {override, booking, account, meetingId, key} = await replacementCancellationIdentity(db, current);
  const read = async () => {
    const row = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_REPLACEMENT_CANCEL'").bind(key).first<Row>();
    return row ? JSON.parse(String(row.metadata)) as Row : null;
  };
  const save = async (before:Row, after:Row) => {
    const result = await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_REPLACEMENT_CANCEL' AND metadata=?").bind(JSON.stringify(after),key,JSON.stringify(before)).run();
    if (Number(result.meta.changes)!==1) {
      const latest = await read();
      if (latest?.phase==='CONFIRMED') return latest;
      throw new Error('Replacement cancellation is already processing; retry safely after verification.');
    }
    return after;
  };
  let state = await read();
  if (!state) {
    const initial = {phase:'READY',operationId:crypto.randomUUID(),classId:current.class_id,replacementId:current.id,originalLessonId:current.replaces_lesson_id,providerAccountKey:account,meetingId};
    await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_REPLACEMENT_CANCEL','LESSON_INSTANCE',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,current.id,JSON.stringify(initial)).run();
    state = await read();
  }
  if (!state || state.originalLessonId !== current.replaces_lesson_id || state.classId !== current.class_id) throw new Error('The saved cancellation belongs to a different source relationship.');
  const alreadyConfirmed = override?.phase==='CANCELLED' || (!override && booking?.provider_status==='CANCELLED');
  const providerAccountKey = account as ZoomProviderAccountKey;
  if (state.phase!=='CONFIRMED') {
    if (alreadyConfirmed) state = await save(state,{...state,phase:'CONFIRMED'});
    else {
      const token = await getZoomAccessToken(providerAccountKey);
      if (state.phase==='READY') {
        state = await save(state,{...state,phase:'CANCELLING'});
        if(state.phase!=='CONFIRMED')try {
          if (zoomAccountRequiresHostIdentity(account)) {
            const hostId = override ? override.hostId : await savedZoomReplacementHost(booking?.id, account, meetingId);
            const meeting = (await getZoomMeeting(providerAccountKey, token, Number(meetingId))).data;
            if (!hostId || meeting.host_id !== hostId || String(meeting.id) !== meetingId) throw new ZoomApiError(409);
          }
          await deleteZoomMeeting(providerAccountKey,token,Number(meetingId));
          state = await save(state,{...state,phase:'CONFIRMED'});
        } catch(error) {
          // A failed DELETE is not proof of absence, including generic 404.
          try { await getZoomMeeting(providerAccountKey,token,Number(meetingId)); }
          catch(confirmation) {
            if(confirmation instanceof ZoomApiError && confirmation.zoomCode===3001) state = await save(state,{...state,phase:'CONFIRMED'});
          }
          if(state.phase!=='CONFIRMED') {
            if(error instanceof ZoomApiError && [400,401,403,404,409,422,429].includes(error.status)) await save(state,{...state,phase:'READY'});
            throw new Error('Replacement cancellation is unconfirmed; no Regular recovery has started. Retry cancellation safely.');
          }
        }
      } else {
        try { await getZoomMeeting(providerAccountKey,token,Number(meetingId)); state=await save(state,{...state,phase:'READY'}); }
        catch(error) {
          if(error instanceof ZoomApiError && error.zoomCode===3001) state = await save(state,{...state,phase:'CONFIRMED'});
        }
        if(state.phase!=='CONFIRMED')throw new Error('Replacement cancellation is still pending verification; no additional cancellation was submitted.');
      }
    }
  }
  // Repair local provider flags from the confirmed receipt without another DELETE.
  if (override && override.phase!=='CANCELLED') await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(JSON.stringify({...override,phase:'CANCELLED'}),`zoom-restored-provider:${String(current.id)}`,JSON.stringify(override)).run();
  if (booking && !override) await db.prepare("UPDATE zoom_booking_requests SET provider_status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND provider_account_key=? AND provider_meeting_id=?").bind(booking.id,account,meetingId).run();
  return {operationId:String(state.operationId),cancellationStatus:'CONFIRMED' as const};
}
