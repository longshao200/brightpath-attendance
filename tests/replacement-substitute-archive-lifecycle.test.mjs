import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const page = fs.readFileSync("components/workspace/brightpath-workspace.tsx", "utf8");
const sync = fs.readFileSync("lib/zoom-class-sync.ts", "utf8");
const lifecycle = fs.readFileSync("lib/zoom-class-lifecycle.mjs", "utf8");
const archive = api.slice(api.indexOf('case "remove_class"'), api.indexOf('case "restore_class"'));
const restore = api.slice(api.indexOf('case "restore_class"'), api.indexOf('case "permanent_delete_class"'));

test("Archive and Restore dialogs are single-flight and cannot close while busy", () => {
  const dialogs = page.slice(page.indexOf("function RemoveClassDialog"), page.indexOf("function PermanentDeleteClassDialog"));
  assert.equal((dialogs.match(/const submitting = useRef\(false\)/g) ?? []).length, 2);
  assert.equal((dialogs.match(/if \(submitting\.current\) return/g) ?? []).length, 2);
  assert.match(dialogs, /Archiving…/);
  assert.match(dialogs, /Restoring…/);
  assert.equal((dialogs.match(/!open && !busy && !submitting\.current && close/g) ?? []).length, 2);
});

test("multi-account Archive is concurrent, retryable and reports account-specific failure", () => {
  assert.match(sync, /removeOwnedZoomMappings\(\{/);
  assert.match(lifecycle, /Promise\.all\(Array\.from/);
  assert.match(lifecycle, /providerAccountKey: String\(resource\.provider_account_key\).*classSlotId/);
  assert.match(sync, /isZoomResourceAbsent\(error\)/);
  assert.match(sync, /providerStatus: error\.status, providerCode: error\.zoomCode/);
  assert.match(archive, /Zoom Account 1/);
  assert.match(archive, /Zoom Account 2/);
  assert.match(archive, /ZOOM_ARCHIVE_INCOMPLETE/);
  assert.ok(archive.indexOf("removeZoomClassMeeting") < archive.indexOf("status='ARCHIVED'"));
});

test("multi-account Restore reports exact failures and activates only after original-series verification", () => {
  assert.match(restore, /verifyZoomClassRestore/);
  assert.match(restore, /zoomFailures: zoomSync\.failures/);
  assert.match(restore, /ZOOM_RESTORE_BLOCKED/);
  assert.match(restore, /ZOOM_RESTORE_INCOMPLETE/);
  assert.ok(restore.indexOf("zoomSync.status === \"FAILED\"") < restore.indexOf("UPDATE classes SET status='ACTIVE'"));
  const verification=sync.slice(sync.indexOf("export async function verifyZoomClassRestore"),sync.indexOf("export async function commitZoomClassRestore"));
  assert.match(verification, /ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS/);
  assert.match(verification, /ORIGINAL_MAPPING_CHANGED/);
  assert.match(verification, /await renewArchivedZoomSeries/);
  assert.match(sync, /UPDATE zoom_class_mappings SET zoom_meeting_id=\?/);
});

test("Archive and Restore SQL failures never fall through to generic save copy", () => {
  const catchBlock = api.slice(api.lastIndexOf("} catch (error)"));
  assert.match(catchBlock, /operation === "remove_class"/);
  assert.match(catchBlock, /Zoom cleanup is incomplete/);
  assert.match(catchBlock, /operation === "restore_class"/);
  assert.match(catchBlock, /Provider reconciliation is incomplete/);
});
