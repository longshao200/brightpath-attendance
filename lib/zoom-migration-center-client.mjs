/**
 * Browser helpers for the temporary Zoom Migration Center (Issue #358).
 *
 * A selection of several Classes is only a convenience: each Class is sent as
 * its own request, one after another, and a failure or exception for one Class
 * never stops or changes the others. Classes already in flight are skipped so
 * a double click cannot send a second request for the same Class; the server's
 * receipt compare-and-swap stays the real guard.
 */
export async function runZoomMigrationBatch({ classIds, inFlight, migrate, onResult }) {
  const results = [];
  for (const classId of [...new Set(classIds.map(String))]) {
    if (inFlight.has(classId)) { results.push({ classId, skipped: true }); continue; }
    inFlight.add(classId);
    let result;
    try { result = { classId, ...(await migrate(classId)) }; }
    catch (error) { result = { classId, ok: false, error: error instanceof Error ? error.message : "The request did not complete. Refresh to see the saved state." }; }
    finally { inFlight.delete(classId); }
    results.push(result);
    onResult?.(result);
  }
  return results;
}

const REASONS = {
  CLASS_MISSING: "The BrightPath Class no longer exists",
  CLASS_ARCHIVED: "Class is archived",
  CLASS_INACTIVE: "Class is not active",
  LEGACY_CLASS_LEVEL_MAPPING: "Older Class-level Zoom link without a Weekly Schedule",
  HOST_MISSING: "Saved Zoom host is missing",
  NO_WEEKLY_SCHEDULE_POINTER: "No Weekly Schedule points at this meeting",
  POINTER_ON_OTHER_ACCOUNT: "A Weekly Schedule points at a different Zoom account",
  MULTIPLE_OPEN_MIGRATIONS: "More than one open migration for this meeting",
  OPEN_MIGRATION_TO_OTHER_ACCOUNT: "An open migration targets a different Zoom account",
  MAPPING_SWITCHED_RECEIPT_OPEN: "Mapping already switched; receipt needs to be confirmed",
};

export function zoomMigrationReasonLabel(reason) {
  return REASONS[reason] ?? String(reason).replaceAll("_", " ").toLowerCase();
}

const PHASES = { READY: "Waiting to create", CREATING: "Creating meeting", CREATED: "Created, waiting for verification", VERIFIED: "Verified, waiting to switch" };
export function zoomMigrationPhaseLabel(phase) {
  return PHASES[phase] ?? (phase ? String(phase) : "");
}
