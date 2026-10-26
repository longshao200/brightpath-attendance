import { env } from "cloudflare:workers";
import { testBackupBucket } from "@/lib/test-resource-boundaries.mjs";
import { getDb, requireUser } from "@/lib/server-auth";
import { backupHealth, createSystemRecoveryPoint, loadRecoveryObject, PROTECTED_TABLES, RECOVERY_DOMAINS, restoreSystemRecoveryPoint, type RecoveryBucket } from "@/lib/system-recovery";

function runtime() { return env as unknown as { SYSTEM_BACKUPS?: RecoveryBucket; ENVIRONMENT?: string; APPLICATION_VERSION?: string; TEST_BACKUP_BUCKET_NAME?: string }; }
async function requireMainAdminActor(request: Request) {
  const user = await requireUser(request);
  // Enter Teacher View intentionally loses recovery access even though actorRole remains admin.
  if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN" || user.viewingAsTeacher) throw new Response(JSON.stringify({ error: "Main Admin actor access required." }), { status: 403, headers: { "content-type": "application/json" } });
  return user;
}
function bucket() { const value=runtime().SYSTEM_BACKUPS; if(!value) throw new Error("Independent backup storage is not configured."); return runtime().ENVIRONMENT === "test" ? testBackupBucket(value, runtime().TEST_BACKUP_BUCKET_NAME) : value; }
function options() { return { environment: runtime().ENVIRONMENT ?? "unknown", applicationVersion: runtime().APPLICATION_VERSION ?? "unknown" }; }

export async function GET(request: Request) {
  try {
    await requireMainAdminActor(request); const url=new URL(request.url); const db=getDb();
    if(url.searchParams.get("id")) {
      const point=await db.prepare("SELECT * FROM system_recovery_points WHERE id=? LIMIT 1").bind(url.searchParams.get("id")).first<Record<string,unknown>>();
      if(!point) return Response.json({error:"Recovery point not found."},{status:404});
      const object=await loadRecoveryObject(bucket(),String(point.storage_key));
      const current:Record<string,number>={}; for(const {name:table} of PROTECTED_TABLES) current[table]=Number((await db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<Record<string,unknown>>())?.count??0);
      return Response.json({ point: safePoint(point), manifest: object.manifest, backupCounts: object.manifest.recordCounts, currentCounts: current }, {headers:{"Cache-Control":"private, no-store"}});
    }
    const rows=(await db.prepare("SELECT * FROM system_recovery_points ORDER BY created_at DESC LIMIT 100").all<Record<string,unknown>>()).results;
    const latest=rows.find((row)=>row.status==="HEALTHY"&&row.validation_status==="PASS");
    const activeRestore=await db.prepare("SELECT id,phase,started_at,failure_reason FROM system_restore_jobs ORDER BY requested_at DESC LIMIT 1").first<Record<string,unknown>>();
    return Response.json({health:backupHealth(latest?.completed_at),latest:latest?safePoint(latest):null,points:rows.map(safePoint),activeRestore,protectedDomains:RECOVERY_DOMAINS},{headers:{"Cache-Control":"private, no-store"}});
  } catch(error) { if(error instanceof Response)return error; console.error("system_recovery_get_failed",{errorType:error instanceof Error?error.name:"unknown"}); return Response.json({error:error instanceof Error?error.message:"Unable to load System Recovery."},{status:503}); }
}

function safePoint(row:Record<string,unknown>) { return {id:row.id,createdAt:row.created_at,completedAt:row.completed_at,status:row.status,schemaVersion:row.schema_version,applicationVersion:row.application_version,sourceEnvironment:row.source_environment,checksumSha256:row.checksum_sha256,sizeBytes:row.size_bytes,recordCounts:typeof row.record_counts==="string"?JSON.parse(row.record_counts):row.record_counts,retentionTier:row.retention_tier,retainUntil:row.retain_until,validationStatus:row.validation_status,failureReason:row.failure_reason,triggerType:row.trigger_type}; }

export async function POST(request: Request) {
  try {
    const user=await requireMainAdminActor(request); const body=await request.json() as Record<string,unknown>; const db=getDb();
    if(body.action==="create") { const result=await createSystemRecoveryPoint(db,bucket(),{...options(),trigger:"MANUAL"}); return Response.json(result,{status:result.status==="FAILED"?503:result.status==="SKIPPED"?409:201}); }
    if(body.action!=="restore"||typeof body.recoveryPointId!=="string") return Response.json({error:"Invalid System Recovery request."},{status:400});
    const point=await db.prepare("SELECT * FROM system_recovery_points WHERE id=? LIMIT 1").bind(body.recoveryPointId).first<Record<string,unknown>>();
    if(!point)return Response.json({error:"Recovery point not found."},{status:404});
    const result=await restoreSystemRecoveryPoint(db,bucket(),point,user.id,body.domains,body.confirmation,body.mode==="FULL",options());
    return Response.json(result,{status:202});
  } catch(error) { if(error instanceof Response)return error; const message=error instanceof Error?error.message:"System restore failed."; console.error("system_recovery_post_failed",{errorType:error instanceof Error?error.name:"unknown"}); return Response.json({error:message},{status:/confirm|missing required|Select at least|valid for restore|Incompatible/.test(message)?409:503}); }
}
