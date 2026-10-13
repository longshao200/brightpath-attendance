export const STUDENT_REMOVAL_PENDING_KEY = 'brightpath:pending-student-removal';
export class StudentRemovalUnconfirmedError extends Error {
  constructor(message = 'Removal is not yet confirmed. Check the result; do not submit another deletion.') { super(message); this.unconfirmed = true; }
}
async function boundedRequest(request, payload, timeoutMs, onAttempt) {
  const controller = new AbortController();
  const started = performance.now();
  let result, failure;
  let timer;
  try {
    result = await Promise.race([
      request('/api/app', { method: 'POST', body: JSON.stringify(payload), signal: controller.signal }),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new StudentRemovalUnconfirmedError()); }, timeoutMs); }),
    ]);
    return result;
  } catch (error) {
    // Home's ApiError stores JSON in data; test/transport adapters may use body.
    // Preserve authoritative rollback codes instead of losing them on this edge.
    if(error&&typeof error==='object'&&!error.body&&error.data)error.body=error.data;
    failure = error; throw error;
  }
  finally {
    clearTimeout(timer);
    onAttempt?.({action:payload.action,operationId:payload.operationId,elapsedMs:Math.round(performance.now()-started),httpStatus:failure?.status??(result?200:null),code:failure?.body?.code??(failure?(controller.signal.aborted?'CLIENT_TIMEOUT':failure?.status?`HTTP_${failure.status}`:'NETWORK_ERROR'):null),outcome:result?.outcome??failure?.body?.outcome??'UNCONFIRMED'});
  }
}
export async function resolveStudentRemoval(request, payload, { checkOnly = false, timeoutMs = 30000, statusTimeoutMs = 10000, onAttempt } = {}) {
  const confirmed = result => {
    if(result.outcome!=='COMPLETED'||result.operationId!==payload.operationId||result.studentsPermanentlyRemoved!==true||!Array.isArray(result.studentIds)||!Array.isArray(payload.studentIds))return false;
    const completed=[...result.studentIds,...(result.restoredStudentIds??[])];
    return new Set(completed).size===new Set(payload.studentIds).size&&completed.every(id=>payload.studentIds.includes(id));
  };
  if (!checkOnly) {
    try { const result = await boundedRequest(request, payload, timeoutMs, onAttempt); if (confirmed(result)) return result; }
    catch (error) { if (error?.body?.outcome === 'NOT_REMOVED') throw error; }
  }
  let detail, verification;
  try {
    const result = await boundedRequest(request, { action: 'student_removal_status', operationId: payload.operationId, studentIds: payload.studentIds, compact: payload.compact === true, receiptVersion:payload.receiptVersion }, statusTimeoutMs, onAttempt);
    if (confirmed(result)) return result;
    if(result.ok===true&&result.operationId===payload.operationId&&result.outcome==='NOT_REMOVED')throw Object.assign(new Error(result.error||'This operation was not accepted.'),{body:result,verified:true});
    if(result.operationId===payload.operationId&&result.outcome==='UNCONFIRMED'&&result.verificationBlocked===true){
      detail=result.error;verification={code:result.verificationCode,reason:detail};
    }
    if (!verification && Array.isArray(result.presentStudentIds)) detail = `${result.presentStudentIds.length} of ${payload.studentIds.length} selected Students are currently present. Removal is not yet confirmed; check the result again and do not submit another deletion.`;
  } catch(error) {
    if(error?.verified===true&&error?.body?.operationId===payload.operationId)throw error;
    const code=error?.body?.code;
    detail=error?.message;
    if(code==='STUDENT_REMOVAL_SCHEMA_NOT_READY'||[401,403,409].includes(error?.status))verification={code:code??`HTTP_${error.status}`,reason:detail||'Receipt verification requires authorized investigation.'};
    // Read/authorization failures never prove the original write rolled back.
  }
  throw Object.assign(new StudentRemovalUnconfirmedError(detail),verification?{verificationBlocked:verification}:{});
}
export function applyStudentBulkRemoval(data, result) {
  const ids = new Set(result.studentIds.map(String));
  const affected = new Set(result.affectedClassIds.map(String));
  const rosters = result.rosters ?? [];
  const counts = new Map((result.sessionCounts ?? []).map(row => [String(row.id), row]));
  const patchClass = row => affected.has(String(row.id)) ? { ...row, student_count: rosters.filter(item => String(item.class_id) === String(row.id)).length, active_enrolment_count: rosters.filter(item => String(item.class_id) === String(row.id)).length } : row;
  const patchSession = row => ({ ...row, ...(counts.get(String(row.id)) ?? {}), ...(Array.isArray(row.roster) ? { roster: row.roster.filter(student => !ids.has(String(student.student_id ?? student.id))) } : {}) });
  return { ...data,
    students: data.students.filter(row => !ids.has(String(row.id))),
    classes: data.classes.map(patchClass), removedClasses: data.removedClasses.map(patchClass),
    classStudents: [...data.classStudents.filter(row => !affected.has(String(row.class_id)) && !ids.has(String(row.student_id))), ...rosters],
    historyRecords: data.historyRecords.filter(row => !ids.has(String(row.student_id))),
    sessions: data.sessions.map(patchSession), history: data.history.map(patchSession),
    attendanceLessons: data.attendanceLessons.map(row => row.session ? { ...row, session: patchSession(row.session) } : row),
    summary: { ...data.summary, students: result.activeStudentCount, attendanceRate: result.attendanceRate },
  };
}
