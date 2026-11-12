// Phase 4/5 portal frontend separation: portal policy, Teacher route tree and the
// source import boundary of each portal application. Source-level only; the Shared
// API's audience/role checks (apps/api/tests) remain the authoritative enforcement.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { NAVIGATION_MODULES, NAVIGATION_VIEWS } from "../lib/role-navigation.mjs";
import { ADMIN_PORTAL, LEGACY_PORTAL, PORTAL_COMPOSITIONS, TEACHER_PORTAL, portalAcceptsUser, portalAllowsView, portalExcludesView, portalRejectionMessage } from "../lib/portal-composition.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

const teacher = { id: "t", role: "TEACHER", actorRole: "TEACHER", teacherId: "t1", viewingAsTeacher: null, zoomSchedulingEnabled: false };
const zoomTeacher = { ...teacher, zoomSchedulingEnabled: true };
const mainAdmin = { id: "a", role: "MAIN_ADMIN", actorRole: "MAIN_ADMIN", teacherId: null, viewingAsTeacher: null, zoomSchedulingEnabled: true };
const teacherView = { id: "a", role: "TEACHER", actorRole: "MAIN_ADMIN", teacherId: "t1", viewingAsTeacher: { id: "t1", name: "Teacher One" }, zoomSchedulingEnabled: false };

test("portal policies are frozen and keyed by portal id", () => {
  assert.deepEqual(Object.keys(PORTAL_COMPOSITIONS).sort(), ["admin", "legacy", "teacher"]);
  for (const [id, portal] of Object.entries(PORTAL_COMPOSITIONS)) {
    assert.equal(portal.id, id);
    assert.ok(Object.isFrozen(portal) && Object.isFrozen(portal.actorRoles) && Object.isFrozen(portal.excludedModules), id);
  }
});

test("Teacher Portal accepts only a real Teacher actor; Main Admin and Teacher View are refused", () => {
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, teacher), true);
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, zoomTeacher), true);
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, mainAdmin), false);
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, teacherView), false, "Enter Teacher View stays inside the Admin portal");
  // Inconsistent/forged projections are never rendered.
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, { ...teacher, viewingAsTeacher: { id: "t2", name: "Other" } }), false);
  assert.equal(portalAcceptsUser(TEACHER_PORTAL, { ...teacher, role: "MAIN_ADMIN" }), false);
  for (const invalid of [null, undefined, {}, { role: "STUDENT" }, { role: "TEACHER", actorRole: "OWNER" }]) assert.equal(portalAcceptsUser(TEACHER_PORTAL, invalid), false);
  assert.match(portalRejectionMessage(TEACHER_PORTAL), /cannot use the Teacher Portal/);
});

test("Main Admin Portal accepts only a Main Admin actor, including Enter Teacher View", () => {
  assert.equal(portalAcceptsUser(ADMIN_PORTAL, mainAdmin), true);
  assert.equal(portalAcceptsUser(ADMIN_PORTAL, teacherView), true);
  assert.equal(portalAcceptsUser(ADMIN_PORTAL, teacher), false);
  assert.equal(portalAcceptsUser(ADMIN_PORTAL, zoomTeacher), false);
  assert.equal(portalAcceptsUser(ADMIN_PORTAL, { ...teacher, actorRole: undefined }), false);
  assert.match(portalRejectionMessage(ADMIN_PORTAL), /cannot use the Main Admin Portal/);
});

test("legacy website keeps its existing behaviour: no additional client portal guard", () => {
  assert.equal(LEGACY_PORTAL.enforced, false);
  assert.equal(TEACHER_PORTAL.enforced, true);
  assert.equal(ADMIN_PORTAL.enforced, true);
  for (const user of [teacher, zoomTeacher, mainAdmin, teacherView, { role: "TEACHER" }]) assert.equal(portalAcceptsUser(LEGACY_PORTAL, user), true);
  for (const view of NAVIGATION_VIEWS) assert.equal(portalExcludesView(LEGACY_PORTAL, view), false, view);
  assert.equal(portalAcceptsUser(LEGACY_PORTAL, null), false);
});

test("Teacher Portal route tree excludes every Main Admin-owned view; other views follow existing role rules", () => {
  const adminViews = NAVIGATION_VIEWS.filter((view) => NAVIGATION_MODULES[view] === "admin");
  assert.deepEqual(adminViews, ["teachers", "recovery"]);
  for (const view of adminViews) for (const user of [teacher, zoomTeacher, mainAdmin, teacherView]) assert.equal(portalAllowsView(TEACHER_PORTAL, user, view), false, `${view}`);
  assert.deepEqual(NAVIGATION_VIEWS.filter((view) => portalAllowsView(TEACHER_PORTAL, teacher, view)), ["dashboard", "timetable", "students", "classes", "attendance", "history", "reports", "settings"]);
  assert.deepEqual(NAVIGATION_VIEWS.filter((view) => portalAllowsView(TEACHER_PORTAL, zoomTeacher, view)), ["dashboard", "timetable", "zoom", "students", "classes", "attendance", "history", "reports", "settings"]);
  assert.equal(portalAllowsView(TEACHER_PORTAL, teacher, "unknown"), false);
  assert.deepEqual(NAVIGATION_VIEWS.filter((view) => portalExcludesView(TEACHER_PORTAL, view)), adminViews);
  assert.deepEqual(NAVIGATION_VIEWS.filter((view) => portalExcludesView(ADMIN_PORTAL, view)), []);
});

test("Admin and legacy route trees keep all existing Main Admin and Teacher View views", () => {
  const all = (portal, user) => NAVIGATION_VIEWS.filter((view) => portalAllowsView(portal, user, view));
  for (const portal of [ADMIN_PORTAL, LEGACY_PORTAL]) {
    assert.deepEqual(all(portal, mainAdmin), ["dashboard", "timetable", "zoom", "students", "teachers", "classes", "attendance", "history", "reports", "recovery"]);
    assert.deepEqual(all(portal, teacherView), ["dashboard", "timetable", "students", "classes", "attendance", "history", "reports", "settings"]);
  }
  assert.deepEqual(all(ADMIN_PORTAL, teacher), [], "a Teacher session has no Admin route tree");
});

test("workspace core applies the portal policy before rendering and limits navigation to it", () => {
  const core = read("components/workspace/brightpath-workspace.tsx");
  assert.match(core, /const portalRejected = Boolean\(user && data && data\.user && !portalAcceptsUser\(portal, user\)\);/);
  assert.match(core, /if \(portalRejected\) return pendingAccess;/);
  assert.match(core, /setSignInError\(portalRejectionMessage\(portal\)\); setUser\(null\); setData\(null\);/);
  assert.match(core, /const viewBlocked = portalExcludesView\(portal, view\);/);
  assert.match(core, /navigationItems\(user\)\.filter\(\(item\) => portalAllowsView\(portal, user, item\.id\)\)/);
  // Portal identity is a compile-time composition prop, never a header, URL parameter or storage value.
  assert.doesNotMatch(core, /(?:searchParams|URLSearchParams\([^)]*\))\.get\(["']portal["']\)|localStorage\.getItem\(["'][^"']*portal|x-brightpath-portal/i);
  assert.match(core, /const useAdminWorkspace = adminModule\?\.useWorkspace \?\? useNoAdminWorkspace;/);
});

test("shared workspace core holds no Main Admin-only screen code (it ships in the Teacher bundle)", () => {
  const core = read("components/workspace/brightpath-workspace.tsx");
  const admin = read("components/admin/main-admin-workspace.tsx");
  // Moved screens, handlers and Main Admin Dashboard pieces live only in the Admin module.
  for (const name of ["function TeacherDetail(", "function TeacherAddDialog(", "function TeacherEditDialog(", "function PermanentDeleteTeacherDialog(", "function RecoveryCenter(", "function SystemRecovery(", "function WeekPickerDialog(", "async function startDashboardLesson(", "async function enterTeacherView(", "async function returnToMainAdmin(", "async function resetTeacherPassword(", "const dashboardSummary =", "const dashboardLessonGroups =", "const liveSessions ="]) {
    assert.equal(core.includes(name), false, `core still contains ${name}`);
    assert.equal(admin.includes(name), true, `Admin module lost ${name}`);
  }
  for (const marker of ["Copy / Regenerate Link", "Return to Main Admin", "Enter Teacher View for", "/api/system-recovery", "/api/auth/teacher-view", "Active Students", "Recent Attendance", "All Lessons", "Date in week"]) {
    assert.equal(core.includes(marker), false, `core still contains ${marker}`);
    assert.equal(admin.includes(marker), true, `Admin module lost ${marker}`);
  }
  // The core only places the Admin module's slots, each behind the effective Main Admin role.
  assert.match(core, /view === "dashboard" && user\.role === "MAIN_ADMIN" && admin\.dashboardView/);
  assert.match(admin, /dashboardView: mainAdmin \? \(/);
});

// ---- Source import graph (what each portal application can bundle) -------------------
const EXTENSIONS = ["", ".tsx", ".ts", ".mjs", ".js", "/index.ts", "/index.tsx"];
function resolveImport(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = join(root, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null; // package
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  assert.fail(`unresolved import ${spec} from ${relative(root, from)}`);
}
function importGraph(entries) {
  const seen = new Set();
  const queue = entries.map((entry) => join(root, entry));
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !/\.(tsx?|mjs|js)$/.test(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s*["']([^"']+)["']/g)) {
      const spec = match[1] ?? match[2] ?? match[3];
      const target = resolveImport(file, spec.replace(/\?.*$/, ""));
      if (target) queue.push(target);
    }
  }
  return [...seen].map((file) => relative(root, file)).sort();
}
const pageEntries = (app) => {
  const out = [];
  const walk = (dir) => { for (const name of readdirSync(join(root, dir))) { const path = `${dir}/${name}`; if (statSync(join(root, path)).isDirectory()) walk(path); else if (/\.(tsx?|mjs)$/.test(name)) out.push(path); } };
  walk(`apps/${app}/app`); walk(`apps/${app}/worker`);
  return out;
};

test("Teacher Portal application imports no Main Admin module, legacy page or Admin application entry", () => {
  const graph = importGraph(pageEntries("teacher"));
  assert.ok(graph.includes("components/workspace/brightpath-workspace.tsx"), "Teacher portal composes the shared workspace core");
  assert.ok(graph.includes("components/teacher-weekly-board.tsx"), "Teacher dashboard is part of the Teacher portal");
  const forbidden = graph.filter((file) => file.startsWith("components/admin/") || file === "app/page.tsx" || file.startsWith("app/reports/") || file.startsWith("app/recover-admin/") || file.startsWith("apps/admin/"));
  assert.deepEqual(forbidden, []);
});

test("legacy website still composes the Main Admin module", () => {
  const graph = importGraph(["app/page.tsx", "app/reports/page.tsx", "app/reports/results/page.tsx"]);
  assert.ok(graph.includes("components/admin/main-admin-workspace.tsx"));
  assert.ok(graph.includes("components/workspace/brightpath-workspace.tsx"));
});

test("Teacher Portal route tree: own entry, Teacher pages and public QR; no Main Admin recovery page", () => {
  const pages = pageEntries("teacher").filter((file) => file.endsWith("/page.tsx")).map((file) => file.replace("apps/teacher/app", "").replace(/\/?page\.tsx$/, "") || "/").sort();
  assert.deepEqual(pages, ["/", "/account-recovery", "/activate", "/qr", "/qr-download", "/reports", "/reports/results", "/reset-password", "/reset-teacher"]);
  assert.equal(existsSync(join(root, "apps/teacher/app/recover-admin")), false);
  for (const file of ["apps/teacher/app/page.tsx", "apps/teacher/app/reports/page.tsx", "apps/teacher/app/reports/results/page.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /@\/app\/(page|reports)/, file);
    assert.match(source, /<TeacherPortal\b/, file);
  }
  const entry = read("apps/teacher/app/teacher-portal.tsx");
  assert.match(entry, /<BrightPathWorkspace portal=\{TEACHER_PORTAL\} reportPage=\{reportPage\} \/>/);
  assert.doesNotMatch(entry, /adminModule|components\/admin/);
});

test("public Student QR check-in and account pages stay standalone in every application", () => {
  // Students reach /qr signed out; account pages run before sign-in. None of them may pull in the
  // signed-in workspace or any Main Admin screen, on the legacy website or either portal.
  for (const app of ["app", "apps/teacher/app", "apps/admin/app"]) for (const page of ["qr", "activate", "reset-teacher", "reset-password", "account-recovery", "qr-download"]) {
    const graph = importGraph([`${app}/${page}/page.tsx`]);
    assert.deepEqual(graph.filter((file) => file.startsWith("components/admin/") || file.startsWith("components/workspace/") || file === "app/page.tsx"), [], `${app}/${page}`);
  }
});

// ---- Phase 5: Main Admin Portal application -------------------------------------------
test("Admin Portal application composes the Main Admin module and never the Teacher or legacy entries", () => {
  const graph = importGraph(pageEntries("admin"));
  for (const file of ["components/workspace/brightpath-workspace.tsx", "components/admin/main-admin-workspace.tsx", "components/teacher-weekly-board.tsx"]) assert.ok(graph.includes(file), `${file} (Teacher View needs the Teacher dashboard projection)`);
  const forbidden = graph.filter((file) => file.startsWith("apps/teacher/") || file === "app/page.tsx" || file.startsWith("app/reports/"));
  assert.deepEqual(forbidden, []);
  // And the reverse boundary: the Teacher application never reaches the Admin application entry.
  assert.deepEqual(importGraph(pageEntries("teacher")).filter((file) => file.startsWith("apps/admin/")), []);
});

test("Admin Portal route tree: own entry and pages; Teacher-link pages kept while portal URLs are unset", () => {
  const pages = pageEntries("admin").filter((file) => file.endsWith("/page.tsx")).map((file) => file.replace("apps/admin/app", "").replace(/\/?page\.tsx$/, "") || "/").sort();
  // /activate, /reset-teacher, /qr and /qr-download stay: with TEACHER_PORTAL_BASE_URL /
  // PUBLIC_QR_BASE_URL unset, links the Main Admin generates fall back to this origin.
  assert.deepEqual(pages, ["/", "/account-recovery", "/activate", "/qr", "/qr-download", "/recover-admin", "/reports", "/reports/results", "/reset-password", "/reset-teacher"]);
  for (const file of ["apps/admin/app/page.tsx", "apps/admin/app/reports/page.tsx", "apps/admin/app/reports/results/page.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /@\/app\/(page|reports)/, file);
    assert.match(source, /<AdminPortal\b/, file);
  }
  const entry = read("apps/admin/app/admin-portal.tsx");
  assert.match(entry, /<BrightPathWorkspace portal=\{ADMIN_PORTAL\} adminModule=\{mainAdminWorkspace\} reportPage=\{reportPage\} \/>/);
  assert.doesNotMatch(entry, /TEACHER_PORTAL|LEGACY_PORTAL/);
});

test("cross-portal: each portal entry uses its own policy and refuses the other portal's actor", () => {
  assert.match(read("apps/teacher/app/teacher-portal.tsx"), /portal=\{TEACHER_PORTAL\}/);
  assert.match(read("apps/admin/app/admin-portal.tsx"), /portal=\{ADMIN_PORTAL\}/);
  for (const user of [mainAdmin, teacherView]) assert.equal(portalAcceptsUser(TEACHER_PORTAL, user), false);
  for (const user of [teacher, zoomTeacher]) assert.equal(portalAcceptsUser(ADMIN_PORTAL, user), false);
  // Main Admin keeps every existing Main Admin and Teacher View view on its own portal.
  assert.ok(["teachers", "recovery"].every((view) => portalAllowsView(ADMIN_PORTAL, mainAdmin, view)));
  assert.ok(["teachers", "recovery"].every((view) => !portalAllowsView(ADMIN_PORTAL, teacherView, view)), "Teacher View projects the Teacher navigation");
});
