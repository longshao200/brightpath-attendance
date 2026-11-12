import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  NAVIGATION_LABELS,
  NAVIGATION_MODULES,
  NAVIGATION_VIEWS,
  canAccessNavigationView,
  isNavigationView,
  navigationContext,
  navigationLabel,
  navigationTitle,
  visibleNavigationViews,
} from "../lib/role-navigation.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const mainAdmin = { role: "MAIN_ADMIN", actorRole: "MAIN_ADMIN", viewingAsTeacher: null, zoomSchedulingEnabled: true };
const teacher = { role: "TEACHER", actorRole: "TEACHER", viewingAsTeacher: null, zoomSchedulingEnabled: false };
const zoomTeacher = { ...teacher, zoomSchedulingEnabled: true };
// Server projection for Main Admin Enter Teacher View (lib/server-auth.ts):
// effective role TEACHER, actor MAIN_ADMIN, Zoom access of the viewed Teacher.
const teacherView = (zoomSchedulingEnabled) => ({ role: "TEACHER", actorRole: "MAIN_ADMIN", viewingAsTeacher: { id: "t-1", name: "QA Teacher" }, zoomSchedulingEnabled });

test("Main Admin sees every view except Teacher-only Settings, in sidebar order", () => {
  assert.deepEqual(visibleNavigationViews(mainAdmin), ["dashboard", "timetable", "zoom", "students", "teachers", "classes", "attendance", "history", "reports", "recovery"]);
});

test("Teacher without Zoom access sees shared views and Settings but not Teachers, Recovery Center or Zoom Schedule", () => {
  assert.deepEqual(visibleNavigationViews(teacher), ["dashboard", "timetable", "students", "classes", "attendance", "history", "reports", "settings"]);
});

test("Zoom Schedule is visible to Main Admin or a Teacher with zoomSchedulingEnabled", () => {
  assert.equal(canAccessNavigationView(mainAdmin, "zoom"), true);
  assert.equal(canAccessNavigationView({ ...mainAdmin, zoomSchedulingEnabled: false }, "zoom"), true);
  assert.equal(canAccessNavigationView(teacher, "zoom"), false);
  assert.equal(canAccessNavigationView({ role: "TEACHER" }, "zoom"), false);
  assert.equal(canAccessNavigationView(zoomTeacher, "zoom"), true);
  assert.deepEqual(visibleNavigationViews(zoomTeacher), ["dashboard", "timetable", "zoom", "students", "classes", "attendance", "history", "reports", "settings"]);
});

test("Teachers and Recovery Center are Main Admin only; Settings is Teacher only", () => {
  for (const view of ["teachers", "recovery"]) {
    assert.equal(canAccessNavigationView(mainAdmin, view), true, view);
    assert.equal(canAccessNavigationView(zoomTeacher, view), false, view);
    assert.equal(canAccessNavigationView(teacherView(true), view), false, view);
  }
  assert.equal(canAccessNavigationView(mainAdmin, "settings"), false);
  assert.equal(canAccessNavigationView(teacher, "settings"), true);
  assert.equal(canAccessNavigationView(teacherView(false), "settings"), true);
});

test("shared views remain available to both roles", () => {
  for (const view of ["dashboard", "timetable", "students", "classes", "attendance", "history", "reports"]) {
    assert.equal(NAVIGATION_MODULES[view], "shared", view);
    for (const user of [mainAdmin, teacher, zoomTeacher, teacherView(false)]) assert.equal(canAccessNavigationView(user, view), true, `${user.role}:${view}`);
  }
});

test("Main Admin Enter Teacher View follows the effective Teacher role and the viewed Teacher's Zoom access", () => {
  assert.deepEqual(visibleNavigationViews(teacherView(false)), visibleNavigationViews(teacher));
  assert.deepEqual(visibleNavigationViews(teacherView(true)), visibleNavigationViews(zoomTeacher));
  assert.deepEqual(navigationContext(teacherView(false)), { role: "TEACHER", actorRole: "MAIN_ADMIN", portal: "teacher", viewingAsTeacher: true });
  assert.deepEqual(navigationContext(mainAdmin), { role: "MAIN_ADMIN", actorRole: "MAIN_ADMIN", portal: "admin", viewingAsTeacher: false });
  assert.deepEqual(navigationContext(teacher), { role: "TEACHER", actorRole: "TEACHER", portal: "teacher", viewingAsTeacher: false });
});

test("a missing or unknown role grants no navigation", () => {
  for (const user of [null, undefined, {}, { role: "STUDENT" }, { role: "main_admin" }]) {
    assert.deepEqual(visibleNavigationViews(user), []);
    assert.equal(navigationContext(user).portal, null);
  }
  assert.equal(canAccessNavigationView(mainAdmin, "unknown"), false);
  assert.equal(isNavigationView("recovery"), true);
  assert.equal(isNavigationView("admin"), false);
});

test("module rules match the pre-refactor inline sidebar filter for every role/flag combination", () => {
  // Oracle copied from app/page.tsx at baseline 98a7bf9 (admin flags on teachers + recovery).
  const admin = new Set(["teachers", "recovery"]);
  const legacy = (user) => NAVIGATION_VIEWS.filter((id) => (!admin.has(id) || user.role === "MAIN_ADMIN") && (id !== "settings" || user.role === "TEACHER") && (id !== "zoom" || user.role === "MAIN_ADMIN" || user.zoomSchedulingEnabled));
  for (const role of ["MAIN_ADMIN", "TEACHER"]) for (const actorRole of ["MAIN_ADMIN", "TEACHER"]) for (const zoomSchedulingEnabled of [true, false, undefined]) for (const viewingAsTeacher of [null, { id: "t", name: "T" }]) {
    const user = { role, actorRole, zoomSchedulingEnabled, viewingAsTeacher };
    assert.deepEqual(visibleNavigationViews(user), legacy(user), JSON.stringify(user));
  }
});

test("sidebar labels and page titles keep the existing role wording", () => {
  assert.deepEqual(NAVIGATION_VIEWS.map((view) => navigationLabel(view, mainAdmin)), NAVIGATION_VIEWS.map((view) => NAVIGATION_LABELS[view]));
  assert.equal(navigationLabel("classes", teacher), "My Classes");
  assert.equal(navigationLabel("attendance", teacher), "My Attendance");
  assert.equal(navigationLabel("timetable", teacher), "Timetable");
  assert.equal(navigationLabel("classes", mainAdmin), "Classes");
  assert.equal(navigationLabel("attendance", mainAdmin), "QR Attendance");
  assert.equal(navigationTitle("timetable", teacher), "My Timetable");
  assert.equal(navigationTitle("timetable", mainAdmin), "Centre Timetable");
  assert.equal(navigationTitle("classes", teacherView(false)), "My Classes");
  assert.equal(navigationTitle("recovery", mainAdmin), "Recovery Center");
  assert.equal(navigationTitle("zoom", zoomTeacher), "Zoom Schedule");
  assert.equal(navigationTitle("history", teacher), "Attendance History");
  assert.equal(navigationTitle("settings", teacher), "Settings");
});

test("application shell renders sidebar items from the role navigation module after the authoritative user guard", () => {
  const page = read("components/workspace/brightpath-workspace.tsx");
  // Sidebar = role navigation, further limited to the composing portal's route tree.
  assert.match(page, /const nav: NavigationItem\[\] = navigationItems\(user\)\.filter\(\(item\) => portalAllowsView\(portal, user, item\.id\)\);/);
  assert.ok(page.indexOf("if (user && data && !data.user) return pendingAccess") < page.indexOf("navigationItems(user)"));
  assert.ok(page.indexOf("if (portalRejected) return pendingAccess") < page.indexOf("navigationItems(user)"));
  assert.match(page, /<ApplicationSidebar items=\{nav\} active=\{view\}/);
  assert.match(page, /<h1 className="font-semibold">\{navigationTitle\(view, user\)\}<\/h1>/);
  assert.doesNotMatch(page, /admin\?: boolean/);
  // Defence-in-depth render guards: Main Admin screens render only through the injected
  // Admin module and only for the effective Main Admin role.
  assert.match(page, /view === "recovery" && user\.role === "MAIN_ADMIN" && admin\.recoveryView/);
  assert.match(page, /view === "teachers" && user\.role === "MAIN_ADMIN" && admin\.teachersView/);
  assert.match(page, /view === "zoom" && \(user\.role === "MAIN_ADMIN" \|\| user\.zoomSchedulingEnabled\) && <ZoomSchedule/);
  assert.match(page, /view === "dashboard" && user\.role === "TEACHER" && <TeacherWeeklyBoard/);
  // Enter Teacher View banner and passwordless return action moved unchanged to the Admin module.
  const adminModule = read("components/admin/main-admin-workspace.tsx");
  assert.match(page, /\{admin\.banner\}/);
  assert.match(adminModule, /banner: user\.viewingAsTeacher \? <div role="status"/);
  assert.match(adminModule, /Return to Main Admin/);
  assert.match(adminModule, /const mainAdmin = user\.role === "MAIN_ADMIN";/);
  assert.match(adminModule, /recoveryView: mainAdmin \? <RecoveryCenter refreshApp=\{load\} \/> : null/);
  const shared = read("components/shared/role-navigation.ts");
  assert.match(shared, /visibleNavigationViews\(user\)\.map/);
  for (const view of NAVIGATION_VIEWS) assert.match(shared, new RegExp(`\\b${view}: [A-Z]\\w+`), view);
});

test("Teacher, Main Admin and Shared UI modules do not import across portal boundaries", () => {
  const importsOf = (path) => [...read(path).matchAll(/from\s+["'](@\/components\/[^"']+)["']/g)].map((match) => match[1]);
  for (const path of ["components/teacher/index.ts", "components/teacher-weekly-board.tsx"]) assert.ok(importsOf(path).every((spec) => !spec.startsWith("@/components/admin")), path);
  for (const path of ["components/admin/index.ts", "components/admin/teacher-permanent-removal-menu.tsx"]) assert.ok(importsOf(path).every((spec) => !spec.startsWith("@/components/teacher")), path);
  for (const path of ["components/shared/index.ts", "components/shared/role-navigation.ts", "components/application-sidebar.tsx", "components/teacher-timetable.tsx", "components/zoom-schedule.tsx", "components/reports-v2.tsx"]) {
    assert.ok(importsOf(path).every((spec) => !/^@\/components\/(admin|teacher)(\/|$)/.test(spec)), path);
  }
  // The Main Admin module never imports Teacher UI either.
  assert.ok(importsOf("components/admin/main-admin-workspace.tsx").every((spec) => !spec.startsWith("@/components/teacher")));
  // The workspace core composes Shared + Teacher-projection UI (Teacher View on the Admin
  // portal needs the Teacher dashboard) but never imports the Main Admin module.
  const core = read("components/workspace/brightpath-workspace.tsx");
  assert.match(core, /from "@\/components\/shared";/);
  assert.match(core, /import \{ TeacherWeeklyBoard \} from "@\/components\/teacher";/);
  assert.ok(importsOf("components/workspace/brightpath-workspace.tsx").every((spec) => !/^@\/components\/admin(\/|$)/.test(spec)));
  assert.doesNotMatch(core, /function TeacherPermanentRemovalMenu\(/);
  // The legacy website composes the Main Admin module explicitly.
  const legacy = read("app/page.tsx");
  assert.match(legacy, /import \{ mainAdminWorkspace \} from "@\/components\/admin";/);
  assert.match(legacy, /<BrightPathWorkspace portal=\{LEGACY_PORTAL\} adminModule=\{mainAdminWorkspace\}/);
});
