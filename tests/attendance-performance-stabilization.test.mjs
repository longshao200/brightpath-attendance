import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const qr = await readFile(new URL("../app/qr/page.tsx", import.meta.url), "utf8");

function action(name, next) {
  return api.match(new RegExp(`case "${name}"[\\s\\S]*?case "${next}"`))?.[0] ?? "";
}

test("session roster is one scoped joined query and start returns its authoritative roster", () => {
  assert.match(api, /const sessionRosterSql = `SELECT/);
  assert.match(api, /LEFT JOIN attendance_records ar/);
  assert.match(action("session_roster", "set_attendance"), /sessionRosterStatement/);
  assert.doesNotMatch(action("session_roster", "set_attendance"), /ensureClassAccess|Promise\.all/);
  assert.match(action("start_session", "edit_session"), /roster: projectedRoster/);
  assert.match(page, /Array\.isArray\(session\.roster\)/);
});

test("Live polling is single-flight, delayed after an authoritative initial roster, and cleaned up", () => {
  assert.match(page, /document.visibilityState === "visible" && \(!connected.current \|\| Date.now\(\) - lastRosterRead.current >= 5000\)/);
  assert.match(page, /window\.setTimeout\(poll, hasInitialRoster \? 5000 : 0\)/);
  assert.match(page, /stopped = true;\s*window\.clearTimeout\(timer\)/);
  assert.doesNotMatch(page, /window\.setInterval\(refresh/);
  assert.doesNotMatch(page, /setInterval\([^)]*\/api\/app/);
});

test("manual attendance and close use atomic batches rather than per-student awaited writes", () => {
  const setAttendance = action("set_attendance", "save_lesson_note");
  assert.match(setAttendance, /statements\.push\(sessionRosterStatement/);
  assert.match(setAttendance, /await db\.batch\(statements\)/);
  assert.doesNotMatch(setAttendance, /for \([^)]*\) \{[\s\S]*?await db/);
  const close = api.slice(api.indexOf('case "close_session"'));
  assert.match(close, /finalizeAttendanceStatements/);
  assert.match(close, /await db\.batch/);
  assert.doesNotMatch(close, /roster\.results\.map/);
});

test("Lesson Note drafts persist server-side without stale roster overwrite", () => {
  assert.match(action("save_lesson_note", "close_session"), /status='OPEN'/);
  assert.match(page, /draft\.current\.state\(\)\.dirty/);
  assert.match(page, /action: "save_lesson_note"/);
  assert.match(page, /draft\.current\.receive\(result\.lessonNote\)/);
});

test("unselected QR names show an accessible client error before fetch", () => {
  const validation = qr.indexOf('if (!selection)');
  const request = qr.indexOf('fetch("/api/qr"');
  assert.ok(validation > -1 && validation < request);
  assert.match(qr, /Please select your name\./);
  assert.match(qr, /role="alert" aria-live="polite"/);
  assert.match(qr, /noValidate/);
});
