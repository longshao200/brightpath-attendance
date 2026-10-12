const pending = new Set();
export class ClassLifecycleUnconfirmedError extends Error {
  constructor() { super('The Class result is not yet confirmed. Check result before trying another change.'); this.unconfirmed = true; }
}
async function bounded(request, payload, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([request('/api/app', { method:'POST', body:JSON.stringify(payload), signal:controller.signal }), new Promise((_,reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new ClassLifecycleUnconfirmedError()); },timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}
export async function resolveClassLifecycle(request, payload, {accountId = '', storage, timeoutMs = 60000, statusTimeoutMs = 10000} = {}) {
  const key = `brightpath:class-result:${accountId}:${payload.classId}:${payload.action}`;
  const remember = () => { pending.add(key); try { storage?.setItem(key,'pending'); } catch { /* keep in-memory guard */ } };
  const forget = () => { pending.delete(key); try { storage?.removeItem(key); } catch { /* best effort */ } };
  let checkOnly = payload.checkOnly || pending.has(key);
  try { checkOnly ||= storage?.getItem(key) === 'pending'; } catch { /* storage unavailable */ }
  const confirmed = result => result?.ok === true && (result.classId == null || String(result.classId) === String(payload.classId)) && (payload.action === 'permanent_delete_class' ? result.permanentlyDeleted === true : payload.action === 'restore_class' ? result.restored === true : result.removed === true);
  if (!checkOnly) {
    remember();
    try {
      const result = await bounded(request,payload,timeoutMs);
      if (confirmed(result)) { forget(); return {...result,classId:payload.classId}; }
    } catch (error) {
      // A deliberate rejection before the commit is safe to display/retry.
      // Transport errors, invalid success bodies and generic server failures are uncertain.
      if ((error?.data ?? error?.body)?.classMutationCommitted === false || (error?.status >= 400 && error?.status < 500)) { forget(); throw error; }
    }
  }
  try {
    const result = await bounded(request,{action:'class_lifecycle_status',classId:payload.classId,lifecycleAction:payload.action},statusTimeoutMs);
    if (confirmed(result)) { forget(); return {...result,classId:payload.classId}; }
  } catch { /* keep pending: another click can only check status */ }
  remember();
  throw new ClassLifecycleUnconfirmedError();
}
export function applyClassLifecycle(data, result, action) {
  const id = String(result.classId);
  const source = [...data.classes,...data.removedClasses].find(row => String(row.id) === id);
  const classes = data.classes.filter(row => String(row.id) !== id);
  const removedClasses = data.removedClasses.filter(row => String(row.id) !== id);
  if (source && action === 'restore_class') classes.push({...source,status:'ACTIVE'});
  if (source && action === 'remove_class') removedClasses.push({...source,status:'ARCHIVED'});
  const next = {...data,classes,removedClasses,summary:{...data.summary,classes:classes.length}};
  if (action !== 'restore_class') for (const key of ['upcoming','attendanceLessons','substituteDuties']) next[key] = (data[key] ?? []).filter(row => String(row.class_id) !== id);
  if (action === 'permanent_delete_class') {
    next.classStudents = data.classStudents.filter(row => String(row.class_id) !== id);
    const slots = new Set((data.weeklySlots ?? []).filter(row => String(row.class_id) === id).map(row => String(row.id)));
    for (const key of ['weeklySlots','classTeachers','legacyZoomMappings']) next[key] = (data[key] ?? []).filter(row => String(row.class_id) !== id);
    for (const key of ['slotTeachers','slotProviderMappings']) next[key] = (data[key] ?? []).filter(row => !slots.has(String(row.slot_id)));
    // Attendance History and its original FK graph are preserved by deletion.
    next.students = data.students.map(row => ({...row,...(result.studentMemberships ?? []).find(member => String(member.id) === String(row.id))}));
  }
  return next;
}
