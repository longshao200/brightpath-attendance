// Role-aware navigation rules for the BrightPath application shell.
//
// Phase 1 of the Teacher Portal / Main Admin Portal separation: this module is
// the single source of truth for which top-level views each role can reach from
// the sidebar and what each view is called. It is UI projection only; every
// view's data and mutations remain authorized on the server.
//
// `user.role` is the *effective* role. While a Main Admin is in Enter Teacher
// View the server projects `role: "TEACHER"`, `actorRole: "MAIN_ADMIN"` and
// `viewingAsTeacher`, so navigation intentionally follows the effective
// Teacher role (including Settings and the viewed Teacher's Zoom access).

/** Sidebar order. */
export const NAVIGATION_VIEWS = Object.freeze([
  "dashboard",
  "timetable",
  "zoom",
  "students",
  "teachers",
  "classes",
  "attendance",
  "history",
  "reports",
  "recovery",
  "settings",
]);

export const NAVIGATION_LABELS = Object.freeze({
  dashboard: "Dashboard",
  timetable: "Timetable",
  zoom: "Zoom Schedule",
  students: "Students",
  teachers: "Teachers",
  classes: "Classes",
  attendance: "QR Attendance",
  history: "Attendance History",
  reports: "Reports",
  recovery: "Recovery Center",
  settings: "Settings",
});

/**
 * Which portal module owns each view.
 * - admin: Main Admin only.
 * - teacher: Teacher (or Main Admin in Teacher View) only.
 * - shared: both roles; content is scoped by the server for each role.
 * Zoom Schedule is shared but additionally gated by `zoomSchedulingEnabled`.
 */
export const NAVIGATION_MODULES = Object.freeze({
  dashboard: "shared",
  timetable: "shared",
  zoom: "shared",
  students: "shared",
  teachers: "admin",
  classes: "shared",
  attendance: "shared",
  history: "shared",
  reports: "shared",
  recovery: "admin",
  settings: "teacher",
});

const TEACHER_LABELS = Object.freeze({ classes: "My Classes", attendance: "My Attendance" });

export function isNavigationView(value) {
  return typeof value === "string" && NAVIGATION_VIEWS.includes(value);
}

/** Effective role used for navigation, or null when the payload is not authoritative. */
export function navigationRole(user) {
  return user && (user.role === "MAIN_ADMIN" || user.role === "TEACHER") ? user.role : null;
}

export function canAccessNavigationView(user, view) {
  const role = navigationRole(user);
  if (!role || !isNavigationView(view)) return false;
  const owner = NAVIGATION_MODULES[view];
  if (owner === "admin") return role === "MAIN_ADMIN";
  if (owner === "teacher") return role === "TEACHER";
  if (view === "zoom") return role === "MAIN_ADMIN" || Boolean(user.zoomSchedulingEnabled);
  return true;
}

export function visibleNavigationViews(user) {
  return NAVIGATION_VIEWS.filter((view) => canAccessNavigationView(user, view));
}

/** Sidebar label for a view. */
export function navigationLabel(view, user) {
  if (navigationRole(user) === "TEACHER" && view in TEACHER_LABELS) return TEACHER_LABELS[view];
  return NAVIGATION_LABELS[view];
}

/** Page header title for a view. */
export function navigationTitle(view, user) {
  const role = navigationRole(user);
  if (view === "timetable" && role === "TEACHER") return "My Timetable";
  if (view === "timetable" && role === "MAIN_ADMIN") return "Centre Timetable";
  return navigationLabel(view, user);
}

/**
 * Distinguishes the signed-in actor from the effective portal. A Main Admin in
 * Enter Teacher View keeps `actorRole: "MAIN_ADMIN"` but uses the Teacher portal.
 */
export function navigationContext(user) {
  const role = navigationRole(user);
  const actorRole = user && (user.actorRole === "MAIN_ADMIN" || user.actorRole === "TEACHER") ? user.actorRole : null;
  return {
    role,
    actorRole,
    portal: role === "MAIN_ADMIN" ? "admin" : role === "TEACHER" ? "teacher" : null,
    viewingAsTeacher: Boolean(user && user.viewingAsTeacher),
  };
}
