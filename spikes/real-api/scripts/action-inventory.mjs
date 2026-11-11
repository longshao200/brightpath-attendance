#!/usr/bin/env node
// Static source inventory of the /api/app POST action branches (Phase 3A).
// It reads app/api/app/route.ts and reports, per action, the guards and
// dependencies visible in that action's own branch. It is a REVIEW AID, not an
// authorization proof: helpers called by a branch can apply further checks.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { updateScopes } from "../../../lib/teacher-update-scopes.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const source = readFileSync(`${repoRoot}app/api/app/route.ts`, "utf8");
const post = source.slice(source.indexOf("export async function POST("));
const switchBody = post.slice(post.indexOf("switch (body.action)"));
const lines = switchBody.split("\n");

const blocks = [];
let pending = [];
let current = null;
for (const line of lines) {
  const match = line.match(/^ {6}case "([a-z_]+)":/);
  if (match) {
    if (current) { blocks.push(current); current = null; }
    pending.push(match[1]);
    if (/\{\s*(\/\/.*)?$/.test(line)) { current = { actions: pending, body: "" }; pending = []; }
    continue;
  }
  if (/^ {6}default:/.test(line)) { if (current) blocks.push(current); current = null; break; }
  if (current) current.body += `${line}\n`;
}
if (current) blocks.push(current);

const has = (body, pattern) => pattern.test(body);
const rows = blocks.flatMap(({ actions, body }) => actions.map((action) => {
  const guards = [];
  if (has(body, /user\.role !== "MAIN_ADMIN"\)\s*throw/)) guards.push("MAIN_ADMIN only");
  if (has(body, /ensureClassAccess\(/)) guards.push("ensureClassAccess");
  if (has(body, /ensureClassLifecycleAccess\(/)) guards.push("ensureClassLifecycleAccess");
  if (has(body, /ensureStudentAccess\(/)) guards.push("ensureStudentAccess");
  if (has(body, /ensureLessonAttendanceAccess\(/)) guards.push("ensureLessonAttendanceAccess");
  if (has(body, /user\.role === "TEACHER"|user\.role !== "TEACHER"|user\.role === 'TEACHER'/)) guards.push("Teacher-specific branch");
  if (has(body, /user\.role (===|!==) "MAIN_ADMIN"/) && !guards.includes("MAIN_ADMIN only")) guards.push("Main Admin-specific branch");
  if (has(body, /\?='MAIN_ADMIN' OR/)) guards.push("inline SQL Main Admin / class-team filter");
  if (has(body, /\b[a-zA-Z]+\((db, )?user[,)]/)) guards.push("user passed to helper (helper-scoped)");
  const writes = has(body, /\b(INSERT INTO|UPDATE [a-z_]+ SET|DELETE FROM)\b/) || has(body, /\b(permanentlyRemove|restore[A-Z]|archive|remove[A-Z]|create[A-Z]|cancel[A-Z]|bulkPermanently|studentBulkOperation|issueLessonQr|resetLessonQr|finalizeAttendance)/);
  const providers = [
    has(body, /[Zz]oom/) && "Zoom",
    has(body, /Google|syncLessonToGoogle|Calendar/) && "Google Calendar",
    has(body, /Email|sendTeacherAccessEmail|stagingEmailConfiguration/) && "Email",
    has(body, /RecoverySnapshot|markDeleteFailed/) && "Recovery snapshot",
  ].filter(Boolean);
  return { action, guards, writes, providers, waitUntil: has(body, /waitUntil/), liveUpdateScopes: updateScopes("/api/app", action) };
}));

const markdown = [
  "| Action | Access checks visible in the branch | Direct write visible in branch | Provider / side-system referenced | `waitUntil` | Live-update scopes |",
  "| --- | --- | --- | --- | --- | --- |",
  ...rows.map((row) => `| \`${row.action}\` | ${row.guards.join(", ") || "requireUser only — no further check visible"} | ${row.writes ? "yes" : "none visible (helpers may write)"} | ${row.providers.join(", ") || "—"} | ${row.waitUntil ? "yes" : "—"} | ${row.liveUpdateScopes.join(", ") || "—"} |`),
].join("\n");

const out = process.argv[2];
if (out) writeFileSync(out, JSON.stringify({ count: rows.length, rows }, null, 2) + "\n");
console.log(markdown);
console.error(`${rows.length} actions`);
