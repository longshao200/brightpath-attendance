import { getDb, requireUser } from "@/lib/server-auth";
import { inspectZoomAccountRevert, recoverCreatedZoomHost, recoverTarranZoomHost, revertZoomAccountToSource, runZoomAccountMigrations, ZoomMigrationError } from "@/lib/zoom-class-sync";
import { ZOOM_ACCOUNT_MIGRATION_ACTION } from "@/lib/zoom-account-migration.mjs";
import { planZoomMigrationCenterStart, zoomMigrationCenter, ZOOM_MIGRATION_CENTER_SOURCE, ZOOM_MIGRATION_CENTER_TARGET, type ZoomMigrationCenterStartPlan } from "@/lib/zoom-migration-center.mjs";

/**
 * Temporary Main Admin Zoom Migration Center (Issue #358).
 *
 * GET is read-only: SELECTs only, no Zoom call.
 * POST migrates exactly one Class. The client sends only its classId; source
 * and target accounts, mappings, meeting IDs and status are all derived here.
 * Removing this route later removes no receipt, mapping or meeting.
 */
type Row = Record<string, unknown>;
const SOURCE = ZOOM_MIGRATION_CENTER_SOURCE, TARGET = ZOOM_MIGRATION_CENTER_TARGET;
const noStore = { "Cache-Control": "private, no-store" };

async function requireMainAdmin(request: Request) {
  const user = await requireUser(request);
  // Main Admin in Teacher View acts as a Teacher here too.
  if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") {
    throw new Response(JSON.stringify({ error: "Only the Main Admin can use the Zoom Migration Center." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return user;
}

function malaysiaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const plain = (rows: Row[]) => rows.map((row) => ({ ...row, ...(row.lesson_date != null ? { lesson_date: String(row.lesson_date).slice(0, 10) } : {}) }));

/** The same rows the staging inventory script reads, optionally narrowed to one Class. */
async function readCenter(classId?: string) {
  const db = getDb();
  const only = classId ? " AND class_id=?" : "";
  const bindClass = (values: unknown[]) => (classId ? [...values, classId] : values);
  const mappings = await db.prepare(`SELECT provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state FROM zoom_class_mappings
    WHERE provider_account_key IN (?,?)${only} ORDER BY class_id,zoom_meeting_id`).bind(...bindClass([SOURCE, TARGET])).all<Row>();
  const slotPointers = await db.prepare(`SELECT pm.slot_id,ws.class_id,pm.provider,pm.provider_account_key,pm.external_resource_id,pm.status
    FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id
    WHERE pm.provider='ZOOM' AND (pm.provider_account_key=? OR ws.class_id IN (SELECT class_id FROM zoom_class_mappings WHERE provider_account_key=?))${classId ? " AND ws.class_id=?" : ""}
    ORDER BY pm.slot_id`).bind(...bindClass([SOURCE, SOURCE])).all<Row>();
  const bookings = await db.prepare(`SELECT id,class_id,lesson_type,lesson_date,status,provider_status,provider_account_key,provider_meeting_id,provider_meeting_kind
    FROM zoom_booking_requests WHERE provider_account_key=?${only} ORDER BY lesson_date,id`).bind(...bindClass([SOURCE])).all<Row>();
  const receipts = await db.prepare(`SELECT id,action,metadata FROM audit_logs WHERE action LIKE 'ZOOM%' AND metadata LIKE ?${classId ? " AND entity_type='CLASS' AND entity_id=?" : ""} ORDER BY id`)
    .bind(...bindClass([`%"${SOURCE}"%`])).all<Row>();
  const classIds = new Set<string>();
  for (const row of [...mappings.results, ...slotPointers.results, ...bookings.results]) if (row.class_id) classIds.add(String(row.class_id));
  for (const row of receipts.results) {
    if (row.action !== ZOOM_ACCOUNT_MIGRATION_ACTION) continue;
    try { const state = JSON.parse(String(row.metadata)); if (state?.classId) classIds.add(String(state.classId)); } catch { /* not a receipt */ }
  }
  const ids = [...classIds].sort();
  const classes = ids.length ? (await db.prepare(`SELECT id,name,subject,status FROM classes WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`).bind(...ids).all<Row>()).results : [];
  return zoomMigrationCenter({ today: malaysiaToday(), classes, mappings: mappings.results, slotPointers: slotPointers.results, bookings: plain(bookings.results), receipts: receipts.results });
}

export async function GET(request: Request) {
  try {
    await requireMainAdmin(request);
    return Response.json(await readCenter(), { headers: noStore });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error("zoom_migration_center_read_failed", { errorName: error instanceof Error ? error.name : typeof error });
    return Response.json({ error: "Unable to load the Zoom Migration Center." }, { status: 500, headers: noStore });
  }
}

/** One guard row per condition: a false condition inserts a NULL action and aborts the batch. */
function guard(db: ReturnType<typeof getDb>, actorId: string, classId: string, sql: string, values: unknown[]) {
  return db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,CASE WHEN ${sql} THEN 'ZOOM_MIGRATION_CENTER_GUARD' ELSE NULL END,'CLASS',?,?)`)
    .bind(crypto.randomUUID(), actorId, ...values, classId, JSON.stringify({ source: SOURCE, target: TARGET }));
}

async function startClass(classId: string, actorId: string): Promise<ZoomMigrationCenterStartPlan> {
  const db = getDb();
  const center = await readCenter(classId);
  const previousSlots = (await db.prepare(`SELECT ws.id,pm.provider_account_key,pm.external_resource_id FROM class_weekly_slots ws
    JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.id`).bind(classId).all<Row>()).results;
  const mappings = (await db.prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'").bind(classId).all<Row>()).results;
  const receipts = (await db.prepare("SELECT id,metadata FROM audit_logs WHERE action=? AND entity_type='CLASS' AND entity_id=?").bind(ZOOM_ACCOUNT_MIGRATION_ACTION, classId).all<Row>()).results
    .map((row) => ({ id: String(row.id), state: JSON.parse(String(row.metadata)) }));
  const plan = planZoomMigrationCenterStart({ center, classId, actorId, previousSlots, mappings, receipts });
  if (plan.error || plan.completed) return plan;
  const inserts = plan.inserts ?? [], updates = plan.updates ?? [], pointerSlotIds = plan.pointerSlotIds ?? [];
  const writes = [
    ...inserts.map((receipt) => db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'CLASS',?,?) ON CONFLICT(id) DO NOTHING")
      .bind(receipt.id, actorId, ZOOM_ACCOUNT_MIGRATION_ACTION, classId, JSON.stringify(receipt.state))),
    ...updates.map((receipt) => db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?")
      .bind(JSON.stringify(receipt.state), receipt.id, ZOOM_ACCOUNT_MIGRATION_ACTION, JSON.stringify(receipt.before))),
    // Same pointer state an Edit Class account change leaves: target account, DISABLED until the engine commits.
    ...pointerSlotIds.map((slotId) => db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key IN (?,?)")
      .bind(TARGET, slotId, SOURCE, TARGET)),
  ];
  if (writes.length) {
    try {
      await db.batch([
        ...writes,
        guard(db, actorId, classId, "EXISTS (SELECT 1 FROM classes WHERE id=? AND status='ACTIVE')", [classId]),
        // Each written receipt holds exactly the state planned from these reads.
        ...[...inserts, ...updates].map((receipt) => guard(db, actorId, classId, "EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND action=? AND metadata=?)", [receipt.id, ZOOM_ACCOUNT_MIGRATION_ACTION, JSON.stringify(receipt.state)])),
        // The old Account 2 meeting is still the Class's LINKED meeting with the same host.
        ...(plan.guards ?? []).map((item) => guard(db, actorId, classId, "EXISTS (SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND COALESCE(zoom_host_id,'')=? AND disposition='LINKED')",
          [classId, SOURCE, String(item.fromMeetingId), String(item.fromHostId ?? "")])),
        ...pointerSlotIds.map((slotId) => guard(db, actorId, classId, "EXISTS (SELECT 1 FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?)", [slotId, TARGET])),
      ]);
    } catch (error) {
      // A concurrent request may have written the same receipt first. Re-derive
      // from the database: if it is now in progress, resume it; otherwise stop.
      console.info("zoom_migration_center_start_conflict", { classId, errorName: error instanceof Error ? error.name : typeof error });
      const again = planZoomMigrationCenterStart({ center: await readCenter(classId), classId, actorId, previousSlots: [], mappings, receipts: [] });
      if (again.error || again.completed || again.row?.state !== "IN_PROGRESS" || !again.migrationIds?.length) {
        return { error: again.error ?? { status: 409, message: "This Class changed while the migration was starting. Refresh the Migration Center; nothing was migrated." } };
      }
      return { row: again.row, migrationIds: again.migrationIds };
    }
  }
  return { row: plan.row, migrationIds: plan.migrationIds };
}

export async function POST(request: Request) {
  try {
    const user = await requireMainAdmin(request);
    const body = await request.json().catch(() => ({})) as Row;
    const actions = ["migrate_class", "recover_tarran_host", "recover_created_host", "revert_preview", "revert_to_source"];
    if (!actions.includes(String(body.action))) return Response.json({ error: "Unsupported Migration Center action." }, { status: 400, headers: noStore });
    // One Class per request: a batch in the browser is a sequence of these.
    if (typeof body.classId !== "string" || !body.classId.trim()) return Response.json({ error: "Select one Class to migrate." }, { status: 400, headers: noStore });
    const classId = body.classId.trim();
    if (body.action !== "migrate_class" && request.headers.get("origin") !== new URL(request.url).origin) {
      return Response.json({ error: "Same-origin request required." }, { status: 403, headers: noStore });
    }
    // Owner request 2026-12-07: move a Class back from new Zoom Account 2 to its
    // original old Zoom Account 2 meeting. Preview reads only (database + Zoom GET);
    // the revert itself never writes to Zoom.
    if (body.action === "revert_preview" || body.action === "revert_to_source") {
      const result = body.action === "revert_preview" ? await inspectZoomAccountRevert(classId) : await revertZoomAccountToSource(classId, String(user.id));
      console.info("zoom_migration_center_revert", { action: body.action, classId, status: result.status, items: result.items.map(item => ({ status: item.status, reasons: item.reasons })) });
      const ok = body.action === "revert_preview" ? result.status !== "NOTHING_TO_REVERT" : result.status === "REVERTED";
      return Response.json({ ok, ...result }, { status: ok ? 200 : 409, headers: noStore });
    }
    if (body.action === "recover_tarran_host" || body.action === "recover_created_host") {
      const recover = body.action === "recover_created_host" ? recoverCreatedZoomHost : recoverTarranZoomHost;
      const result = await recover(classId, String(user.id));
      const ok = result.status === "COMMITTED";
      return Response.json({ ok, classId, ...result }, { status: ok ? 200 : 502, headers: noStore });
    }
    const started = await startClass(classId, String(user.id));
    if (started.error) {
      return Response.json({ ok: false, classId, error: started.error.message, class: (await readCenter(classId)).classes.find((row) => row.classId === classId) ?? null }, { status: started.error.status, headers: noStore });
    }
    const run = started.migrationIds?.length ? await runZoomAccountMigrations(classId, String(user.id), started.migrationIds) : { results: [], providerRequests: 0 };
    // Persisted state, not this request's view of it, is what the page shows.
    const after = (await readCenter(classId)).classes.find((row) => row.classId === classId) ?? null;
    const failed = run.results.filter((row) => row.status === "FAILED");
    console.info("zoom_migration_center_result", { classId, migrations: run.results.length, failed: failed.length, providerRequests: run.providerRequests, state: after?.state ?? null });
    return Response.json({
      ok: failed.length === 0, classId, class: after,
      results: run.results.map((row) => ({ id: row.id, status: row.status, fromAccount: row.fromAccount, fromMeetingId: row.fromMeetingId, toAccount: row.toAccount, meetingId: row.meetingId ?? null, oldMeetingRetained: row.oldMeetingRetained, failureReason: row.failureReason ?? null })),
      ...(failed.length ? { error: failed[0].failureReason ?? "The Zoom account migration could not be verified. The original meeting and association are retained." } : {}),
    }, { status: failed.length ? 502 : 200, headers: noStore });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof ZoomMigrationError) return Response.json({ ok: false, error: error.message }, { status: 409, headers: noStore });
    console.error("zoom_migration_center_failed", { errorName: error instanceof Error ? error.name : typeof error });
    return Response.json({ ok: false, error: "The Migration Center could not complete this request. Refresh to see the saved state; the original meeting and association are retained." }, { status: 500, headers: noStore });
  }
}
