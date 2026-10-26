import { runTestJob } from './test-resource-boundaries.mjs';

// Existing audit_logs provides durable PK claims without a schema migration.
// A job with an uncertain outcome retains its active lock for reconciliation.
export async function executeTestManualJob(db, actor, { name, key }, run) {
  if (actor?.role !== 'MAIN_ADMIN' || actor.actorRole !== 'MAIN_ADMIN' || actor.viewingAsTeacher
    || !['database-readiness','attendance-finalize'].includes(name)) throw new Error('TEST_JOB_ACTOR_OR_NAME_REJECTED');
  const receipt = `test-job:${key}`;
  const active = `test-job-active:${name}`;
  const update = status => db.prepare('UPDATE audit_logs SET action=? WHERE id=? AND account_id=?').bind(status,receipt,actor.id);
  return runTestJob({ environment:'test',trigger:'manual',actorRole:actor.role,key,
    claim: async () => {
      const claimed = await db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        VALUES (?,?,'TEST_JOB_CLAIMED','TEST_MANUAL_JOB',?,?) ON CONFLICT(id) DO NOTHING RETURNING id`)
        .bind(receipt,actor.id,name,JSON.stringify({version:1})).all();
      if (!claimed.results.length) return false;
      const locked = await db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id)
        VALUES (?,?,'TEST_JOB_ACTIVE','TEST_MANUAL_JOB',?) ON CONFLICT(id) DO NOTHING RETURNING id`).bind(active,actor.id,receipt).all();
      if (!locked.results.length) { await update('TEST_JOB_BUSY').run(); return false; }
      return true;
    }, run: async () => {
      try {
        const result = await run();
        await db.batch([update('TEST_JOB_COMPLETED'),
          db.prepare('DELETE FROM audit_logs WHERE id=? AND entity_id=?').bind(active,receipt)]);
        return { status:'COMPLETED',key,result };
      } catch {
        await update('TEST_JOB_UNCONFIRMED').run().catch(()=>undefined);
        throw new Error('TEST_JOB_UNCONFIRMED_RECONCILE_BEFORE_RETRY');
      }
    } });
}
