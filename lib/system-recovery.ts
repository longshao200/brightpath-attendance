import type { ApplicationDatabase } from "@/lib/database";
import { assertTestRestore } from "@/lib/test-resource-boundaries.mjs";

export const SYSTEM_RECOVERY_SCHEMA_VERSION = "2026-09-system-recovery-v1";
export const RECOVERY_DOMAINS = ["IDENTITY", "TEACHERS", "STUDENTS", "CLASSES_ENROLMENTS", "LESSONS", "ATTENDANCE", "OPERATIONAL_SETTINGS"] as const;
export type RecoveryDomain = typeof RECOVERY_DOMAINS[number];

export interface RecoveryBucket {
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<{ etag?: string } | null>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

type TableSpec = { domain: RecoveryDomain; name: string; columns: string[]; updateOnly?: boolean };
// Deliberately excludes auth_sessions, activation/password-reset/OAuth states, access/refresh
// tokens, recovery payloads and provider event IDs. Password hashes remain inside the
// server-only encrypted-at-rest R2 object so restored accounts can authenticate.
export const PROTECTED_TABLES: TableSpec[] = [
  { domain: "TEACHERS", name: "teachers", columns: ["id","english_name","chinese_name","email","phone","status","last_login_at","created_at","updated_at"] },
  { domain: "IDENTITY", name: "accounts", columns: ["id","username","username_normalized","password_hash","password_salt","role","status","teacher_id","recovery_email","session_version","created_at","updated_at"] },
  { domain: "STUDENTS", name: "students", columns: ["id","english_full_name","normalized_english_name","preferred_name","phone","father_phone","mother_phone","guardian_name","guardian_contact","school","level","notes","created_by_account_id","status","created_at","updated_at"] },
  { domain: "CLASSES_ENROLMENTS", name: "classes", columns: ["id","name","subject","teacher_id","previous_teacher_id","weekly_day","start_date","start_time","end_time","location","platform_type","platform_other_name","calendar_sync_enabled","notes","status","created_at","updated_at"] },
  { domain: "CLASSES_ENROLMENTS", name: "enrolments", columns: ["id","class_id","student_id","status","enrolled_at","ended_at"] },
  { domain: "LESSONS", name: "lesson_instances", columns: ["id","class_id","teacher_id","substitute_teacher_id","substitute_reason","type","status","lesson_date","start_time","end_time","original_occurrence_date","replaces_lesson_id","reason","calendar_sync_enabled","platform_type","platform_other_name","created_at","updated_at"] },
  { domain: "ATTENDANCE", name: "attendance_sessions", columns: ["id","lesson_instance_id","class_id","teacher_id","qr_token_hash","qr_access_code","status","lesson_note","opened_at","expires_at","closed_at"] },
  { domain: "ATTENDANCE", name: "attendance_records", columns: ["id","attendance_session_id","student_id","class_id","student_name_snapshot","status","method","check_in_time","created_at","updated_at"] },
  { domain: "OPERATIONAL_SETTINGS", name: "teacher_calendar_connections", columns: ["id","teacher_id","provider","google_account_email","calendar_id","calendar_name","calendar_sync_default_enabled","created_at","updated_at"], updateOnly: true },
];

export const DOMAIN_DEPENDENCIES: Record<RecoveryDomain, RecoveryDomain[]> = {
  IDENTITY: ["TEACHERS"], TEACHERS: [], STUDENTS: ["IDENTITY"],
  CLASSES_ENROLMENTS: ["TEACHERS", "STUDENTS"], LESSONS: ["TEACHERS", "CLASSES_ENROLMENTS"],
  ATTENDANCE: ["TEACHERS", "STUDENTS", "CLASSES_ENROLMENTS", "LESSONS"], OPERATIONAL_SETTINGS: ["TEACHERS"],
};

export function validateRestoreScope(input: unknown): { ok: true; domains: RecoveryDomain[] } | { ok: false; missing: RecoveryDomain[] } {
  const domains = [...new Set((Array.isArray(input) ? input : []).filter((item): item is RecoveryDomain => RECOVERY_DOMAINS.includes(item as RecoveryDomain)))];
  const chosen = new Set(domains); const missing = new Set<RecoveryDomain>();
  domains.forEach((domain) => DOMAIN_DEPENDENCIES[domain].forEach((dependency) => { if (!chosen.has(dependency)) missing.add(dependency); }));
  return missing.size ? { ok: false, missing: [...missing] } : { ok: true, domains };
}

export function retentionFor(date = new Date(), trigger: "SCHEDULED" | "MANUAL" | "PRE_RESTORE" = "SCHEDULED") {
  if (trigger === "PRE_RESTORE") return { tier: "EMERGENCY", retainUntil: new Date(date.getTime() + 90 * 86400000).toISOString() };
  return { tier: "HALF_HOURLY", retainUntil: new Date(date.getTime() + 24 * 3600000).toISOString() };
}

export function classifyRetention(points: { id: string; createdAt: string }[], now = new Date()) {
  const daily = new Set<string>(); const weekly = new Set<string>();
  for (const point of [...points].sort((a,b) => b.createdAt.localeCompare(a.createdAt))) {
    const age = now.getTime() - Date.parse(point.createdAt); const day = point.createdAt.slice(0,10);
    if (age >= 86400000 && age < 7 * 86400000 && ![...daily].some((id) => points.find((p) => p.id === id)?.createdAt.slice(0,10) === day)) daily.add(point.id);
    if (age >= 7 * 86400000 && age < 93 * 86400000) { const week = `${new Date(point.createdAt).getUTCFullYear()}-${Math.floor((Date.parse(day) - Date.UTC(new Date(point.createdAt).getUTCFullYear(),0,1)) / 604800000)}`; if (![...weekly].some((id) => { const p=points.find((x)=>x.id===id); return p && `${new Date(p.createdAt).getUTCFullYear()}-${Math.floor((Date.parse(p.createdAt.slice(0,10))-Date.UTC(new Date(p.createdAt).getUTCFullYear(),0,1))/604800000)}`===week; })) weekly.add(point.id); }
  }
  return { halfHourly: points.filter((p) => now.getTime() - Date.parse(p.createdAt) < 86400000).map((p)=>p.id), daily: [...daily], weekly: [...weekly] };
}

export async function applyRetentionClassification(db: ApplicationDatabase, now = new Date()) {
  const rows=(await db.prepare("SELECT id,created_at FROM system_recovery_points WHERE status='HEALTHY' AND trigger_type<>'PRE_RESTORE' ORDER BY created_at DESC").all<Record<string,unknown>>()).results.map((row)=>({id:String(row.id),createdAt:String(row.created_at)}));
  const keep=classifyRetention(rows,now);
  for(const id of keep.daily) await update(db,"UPDATE system_recovery_points SET retention_tier='DAILY',retain_until=? WHERE id=?",[new Date(now.getTime()+7*86400000).toISOString(),id]);
  for(const id of keep.weekly) await update(db,"UPDATE system_recovery_points SET retention_tier='WEEKLY',retain_until=? WHERE id=?",[new Date(now.getTime()+93*86400000).toISOString(),id]);
  return keep;
}

async function sha256(value: string) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map((byte)=>byte.toString(16).padStart(2,"0")).join(""); }
async function update(db: ApplicationDatabase, sql: string, values: unknown[]) { await db.prepare(sql).bind(...values).run(); }
function validateSnapshotRelationships(tables: Record<string,{rows:Record<string,unknown>[]}>): string[] {
  const ids=(table:string)=>new Set((tables[table]?.rows??[]).map((row)=>String(row.id))); const errors:string[]=[];
  const teachers=ids("teachers"),accounts=ids("accounts"),students=ids("students"),classes=ids("classes"),lessons=ids("lesson_instances"),sessions=ids("attendance_sessions");
  const requireRef=(table:string,column:string,allowed:Set<string>)=>(tables[table]?.rows??[]).forEach((row)=>{if(row[column]!=null&&!allowed.has(String(row[column])))errors.push(`${table}.${column}:${String(row.id)}`);});
  requireRef("accounts","teacher_id",teachers); requireRef("students","created_by_account_id",accounts); requireRef("classes","teacher_id",teachers); requireRef("classes","previous_teacher_id",teachers); requireRef("enrolments","class_id",classes); requireRef("enrolments","student_id",students); requireRef("lesson_instances","class_id",classes); requireRef("lesson_instances","teacher_id",teachers); requireRef("lesson_instances","substitute_teacher_id",teachers); requireRef("attendance_sessions","lesson_instance_id",lessons); requireRef("attendance_sessions","class_id",classes); requireRef("attendance_sessions","teacher_id",teachers); requireRef("attendance_records","attendance_session_id",sessions); requireRef("attendance_records","student_id",students); requireRef("attendance_records","class_id",classes);
  return errors;
}

// Cron invocations have a 15-minute wall-time limit. A 30-minute lease leaves
// headroom, but cannot turn an interrupted invocation into a permanent mutex.
export const SYSTEM_BACKUP_LEASE_MS = 30 * 60_000;
function recoveryTime(value: unknown) {
  const text=String(value);return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(text)?text:text.replace(" ","T")+"Z");
}

export async function createSystemRecoveryPoint(db: ApplicationDatabase, bucket: RecoveryBucket, options: { environment: string; applicationVersion: string; trigger?: "SCHEDULED"|"MANUAL"|"PRE_RESTORE" }) {
  const id = crypto.randomUUID(); const jobId = crypto.randomUUID(); const created = new Date(); const trigger = options.trigger ?? "SCHEDULED"; const retention = retentionFor(created, trigger); const storageKey = `${options.environment}/${created.toISOString().slice(0,10)}/${id}.json`;
  const active=await db.prepare("SELECT id,started_at,recovery_point_id FROM system_recovery_jobs WHERE status='RUNNING'").first<Record<string,unknown>>();
  const acquisition=[];
  if(active){
    if(!Number.isFinite(recoveryTime(active.started_at))||created.getTime()-recoveryTime(active.started_at)<SYSTEM_BACKUP_LEASE_MS)
      return { status: "SKIPPED" as const, reason: "A system backup is already running." };
    let pointId=active.recovery_point_id;
    // Legacy jobs linked the point only on completion. Associate an orphan only
    // when the exclusive owner's creation window identifies exactly one point.
    if(!pointId){
      const candidates=(await db.prepare("SELECT id,created_at FROM system_recovery_points WHERE status='CREATING' AND source_environment=?").bind(options.environment).all<Record<string,unknown>>()).results
        .filter(p=>recoveryTime(p.created_at)>=recoveryTime(active.started_at)&&recoveryTime(p.created_at)<recoveryTime(active.started_at)+SYSTEM_BACKUP_LEASE_MS);
      if(candidates.length===1)pointId=candidates[0].id;
    }
    const reason="Backup lease expired before completion; invocation was interrupted or exceeded its time budget.";
    if(pointId)acquisition.push(db.prepare("UPDATE system_recovery_points SET status='FAILED',completed_at=CURRENT_TIMESTAMP,validation_status='FAIL',failure_reason=? WHERE id=? AND status='CREATING' AND EXISTS(SELECT 1 FROM system_recovery_jobs WHERE id=? AND status='RUNNING')").bind(reason,pointId,active.id));
    acquisition.push(db.prepare("UPDATE system_recovery_jobs SET status='FAILED',completed_at=CURRENT_TIMESTAMP,failure_reason=?,recovery_point_id=COALESCE(recovery_point_id,?) WHERE id=? AND status='RUNNING'").bind(reason,pointId??null,active.id));
  }
  // Claim, point creation and their link commit together or all roll back.
  acquisition.push(
    db.prepare("INSERT INTO system_recovery_jobs (id,status,started_at) VALUES (?,'RUNNING',?)").bind(jobId,created.toISOString()),
    db.prepare(`INSERT INTO system_recovery_points (id,status,schema_version,application_version,source_environment,storage_key,retention_tier,retain_until,trigger_type) VALUES (?,'CREATING',?,?,?,?,?,?,?)`).bind(id,SYSTEM_RECOVERY_SCHEMA_VERSION,options.applicationVersion,options.environment,storageKey,retention.tier,retention.retainUntil,trigger),
    db.prepare("UPDATE system_recovery_jobs SET recovery_point_id=? WHERE id=? AND status='RUNNING'").bind(id,jobId),
  );
  try { await db.batch(acquisition); }
  catch(error) {
    // Do not disguise connectivity, schema or point-insertion errors as overlap.
    const message=error&&typeof error==="object"&&"message" in error?String(error.message):"";
    if(/system_recovery_jobs_single_running_idx|UNIQUE constraint failed: system_recovery_jobs\./.test(message))
      return { status: "SKIPPED" as const, reason: "A system backup is already running." };
    throw error;
  }
  const ownsLease=async()=>{
    const row=await db.prepare("SELECT id,started_at FROM system_recovery_jobs WHERE id=? AND status='RUNNING'").bind(jobId).first<Record<string,unknown>>();
    if(!row||Date.now()-recoveryTime(row.started_at)>=SYSTEM_BACKUP_LEASE_MS)throw new Error("Backup lease is no longer active.");
  };
  try {
    const tables: Record<string, { columns: string[]; rows: Record<string, unknown>[] }> = {}; const counts: Record<string, number> = {};
    for (const spec of PROTECTED_TABLES) { const result = await db.prepare(`SELECT ${spec.columns.join(",")} FROM ${spec.name}`).all<Record<string,unknown>>(); tables[spec.name] = { columns: spec.columns, rows: result.results }; counts[spec.name] = result.results.length; }
    const relationshipErrors=validateSnapshotRelationships(tables); if(relationshipErrors.length) throw new Error(`Snapshot relationship validation failed (${relationshipErrors.slice(0,5).join(", ")}).`);
    const payloadCore = { snapshotVersion: 1, schemaVersion: SYSTEM_RECOVERY_SCHEMA_VERSION, applicationVersion: options.applicationVersion, sourceEnvironment: options.environment, createdAt: created.toISOString(), tables };
    const payloadJson = JSON.stringify(payloadCore); const checksum = await sha256(payloadJson);
    const manifest = { backupId: id, createdAt: created.toISOString(), completedAt: new Date().toISOString(), status: "HEALTHY", schemaVersion: SYSTEM_RECOVERY_SCHEMA_VERSION, applicationVersion: options.applicationVersion, sourceEnvironment: options.environment, recordCounts: counts, checksumSha256: checksum, retentionTier: retention.tier, retainUntil: retention.retainUntil, storageKey, validationStatus: "PASS" };
    const object = JSON.stringify({ manifest, payload: payloadCore }); const manifestHash = await sha256(JSON.stringify(manifest));
    await ownsLease();
    await bucket.put(storageKey, object, { httpMetadata: { contentType: "application/json" }, customMetadata: { backupId: id, checksumSha256: checksum, schemaVersion: SYSTEM_RECOVERY_SCHEMA_VERSION } });
    await loadRecoveryObject(bucket,storageKey);
    await ownsLease();
    const completed=await db.batch([
      db.prepare("UPDATE system_recovery_points SET status='HEALTHY',completed_at=CURRENT_TIMESTAMP,checksum_sha256=?,manifest_hash_sha256=?,size_bytes=?,record_counts=?,validation_status='PASS' WHERE id=? AND status='CREATING' AND EXISTS(SELECT 1 FROM system_recovery_jobs WHERE id=? AND status='RUNNING')").bind(checksum,manifestHash,new TextEncoder().encode(object).byteLength,JSON.stringify(counts),id,jobId),
      db.prepare("UPDATE system_recovery_jobs SET status='COMPLETED',completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='RUNNING' AND EXISTS(SELECT 1 FROM system_recovery_points WHERE id=? AND status='HEALTHY' AND validation_status='PASS')").bind(jobId,id),
    ]);
    if(completed.some(result=>result.meta.changes!==1))throw new Error("Backup ownership changed before completion.");
    // Retention failure must not downgrade an already committed, verified backup.
    try { await applyRetentionClassification(db,created); }
    catch { console.error("system_backup_retention_failed",{jobId,recoveryPointId:id}); }
    return { status: "HEALTHY" as const, id, manifest };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0,500) : "Backup failed";
    try { await db.batch([
      db.prepare("UPDATE system_recovery_points SET status='FAILED',completed_at=CURRENT_TIMESTAMP,validation_status='FAIL',failure_reason=? WHERE id=? AND status='CREATING'").bind(reason,id),
      db.prepare("UPDATE system_recovery_jobs SET status='FAILED',completed_at=CURRENT_TIMESTAMP,failure_reason=? WHERE id=? AND status='RUNNING'").bind(reason,jobId),
    ]); } catch { console.error("system_backup_failure_state_failed",{jobId,recoveryPointId:id}); }
    console.error("system_backup_failed",{jobId,recoveryPointId:id});
    return { status: "FAILED" as const, id, reason };
  }
}

export async function loadRecoveryObject(bucket: RecoveryBucket, storageKey: string) {
  const object = await bucket.get(storageKey); if (!object) throw new Error("Independent backup object is unavailable.");
  const parsed = JSON.parse(await object.text()) as { manifest: Record<string,unknown>; payload: { sourceEnvironment?: unknown; schemaVersion: string; tables: Record<string,{columns:string[];rows:Record<string,unknown>[]}> } };
  const checksum = await sha256(JSON.stringify(parsed.payload)); if (checksum !== parsed.manifest.checksumSha256) throw new Error("Backup integrity validation failed.");
  if (parsed.payload.schemaVersion !== SYSTEM_RECOVERY_SCHEMA_VERSION) throw new Error(`Incompatible recovery schema ${parsed.payload.schemaVersion}.`);
  return parsed;
}

export function backupHealth(lastCompletedAt: unknown, now = Date.now()) {
  if (!lastCompletedAt) return { status: "UNKNOWN", ageMinutes: null };
  const ageMinutes = Math.max(0, Math.floor((now - Date.parse(String(lastCompletedAt))) / 60000));
  return { status: ageMinutes <= 45 ? "HEALTHY" : ageMinutes <= 90 ? "WARNING" : "ATTENTION_REQUIRED", ageMinutes };
}

export async function restoreSystemRecoveryPoint(db: ApplicationDatabase, bucket: RecoveryBucket, point: Record<string,unknown>, actorId: string, requestedDomains: unknown, confirmation: unknown, full: boolean, backupOptions: { environment:string; applicationVersion:string }) {
  // Reject cross-environment metadata and object contents before a safety
  // snapshot, restore journal, or any database writes in Test.
  if (backupOptions.environment === "test") {
    assertTestRestore(point, backupOptions.environment);
  }
  if (point.status !== "HEALTHY" || point.validation_status !== "PASS") throw new Error("Recovery point is not valid for restore.");
  if (full && confirmation !== "RESTORE") throw new Error("Type RESTORE to confirm full system recovery.");
  const scope = full ? { ok: true as const, domains: [...RECOVERY_DOMAINS] } : validateRestoreScope(requestedDomains);
  if (!scope.ok) throw new Error(`Restore selection is missing required domains: ${scope.missing.join(", ")}.`);
  if (!scope.domains.length) throw new Error("Select at least one recovery domain.");
  if (backupOptions.environment === "test") {
    const object = await loadRecoveryObject(bucket, String(point.storage_key));
    assertTestRestore(point, backupOptions.environment, object.manifest, object.payload);
  }
  const restoreId=crypto.randomUUID(); const auditId=crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO system_restore_jobs (id,recovery_point_id,requested_by_account_id,scope,phase,started_at) VALUES (?,?,?,?, 'CREATING_SAFETY_SNAPSHOT',CURRENT_TIMESTAMP)").bind(restoreId,point.id,actorId,JSON.stringify(scope.domains)),
    db.prepare("INSERT INTO system_recovery_audit (id,action,main_admin_account_id,recovery_point_id,restore_scope,started_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)").bind(auditId,full?"FULL_RESTORE":"SELECTIVE_RESTORE",actorId,point.id,JSON.stringify(scope.domains)),
  ]);
  const safety = await createSystemRecoveryPoint(db,bucket,{...backupOptions,trigger:"PRE_RESTORE"});
  if (safety.status !== "HEALTHY") { await update(db,"UPDATE system_restore_jobs SET phase='FAILED',completed_at=CURRENT_TIMESTAMP,result='FAILED',failure_reason='Safety snapshot failed' WHERE id=?",[restoreId]); throw new Error("Pre-restore safety snapshot failed. Restore was blocked."); }
  await update(db,"UPDATE system_restore_jobs SET phase='VALIDATING_BACKUP',safety_snapshot_id=? WHERE id=?",[safety.id,restoreId]);
  try {
    const snapshot=await loadRecoveryObject(bucket,String(point.storage_key));
    if (backupOptions.environment === "test") assertTestRestore(point, backupOptions.environment, snapshot.manifest, snapshot.payload);
    await update(db,"UPDATE system_restore_jobs SET phase='RESTORING' WHERE id=?",[restoreId]);
    const selectedTables=PROTECTED_TABLES.filter((spec)=>scope.domains.includes(spec.domain)); const statements=[];
        if (full) { statements.push(db.prepare("DELETE FROM auth_sessions")); for (const spec of [...selectedTables].reverse().filter((item)=>!item.updateOnly)) statements.push(db.prepare(`DELETE FROM ${spec.name}`)); }
        for (const spec of selectedTables) for (const row of snapshot.payload.tables[spec.name]?.rows ?? []) {
          if (spec.updateOnly) { const mutable=spec.columns.filter((column)=>!["id","teacher_id","created_at"].includes(column)); statements.push(db.prepare(`UPDATE ${spec.name} SET ${mutable.map((column)=>`${column}=?`).join(",")} WHERE teacher_id=?`).bind(...mutable.map((column)=>row[column]??null),row.teacher_id)); continue; }
          const values=spec.columns.map((column)=>row[column]??null); statements.push(db.prepare(`INSERT INTO ${spec.name} (${spec.columns.join(",")}) VALUES (${spec.columns.map(()=>"?").join(",")}) ON CONFLICT (id) DO UPDATE SET ${spec.columns.filter((column)=>column!=="id").map((column)=>`${column}=excluded.${column}`).join(",")}`).bind(...values));
        }
    await db.batch(statements); await update(db,"UPDATE lesson_calendar_links SET sync_status='PENDING',last_error_code='SYSTEM_RESTORE_RECONCILIATION'",[]).catch(()=>undefined);
    await update(db,"UPDATE system_restore_jobs SET phase='VALIDATING_RESTORE' WHERE id=?",[restoreId]);
    const validation: Record<string,number>={}; for(const spec of selectedTables) validation[spec.name]=Number((await db.prepare(`SELECT COUNT(*) AS count FROM ${spec.name}`).first<Record<string,unknown>>())?.count??0);
    await update(db,"UPDATE system_restore_jobs SET phase='COMPLETED',completed_at=CURRENT_TIMESTAMP,result='PASS',validation_summary=? WHERE id=?",[JSON.stringify(validation),restoreId]);
    await update(db,"UPDATE system_recovery_audit SET completed_at=CURRENT_TIMESTAMP,result='PASS',safety_snapshot_id=? WHERE id=?",[safety.id,auditId]);
    return { restoreId, safetySnapshotId:safety.id, phase:"COMPLETED", validation };
  } catch(error) { const reason=error instanceof Error?error.message.slice(0,500):"Restore failed"; await update(db,"UPDATE system_restore_jobs SET phase='FAILED',completed_at=CURRENT_TIMESTAMP,result='FAILED',failure_reason=? WHERE id=?",[reason,restoreId]); await update(db,"UPDATE system_recovery_audit SET completed_at=CURRENT_TIMESTAMP,result='FAILED',failure_reason=?,safety_snapshot_id=? WHERE id=?",[reason,safety.id,auditId]); throw error; }
}
