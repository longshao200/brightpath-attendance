// Portal composition policy for the BrightPath frontends (Phase 4 / Phase 5).
//
// Each frontend application composes the shared workspace core
// (components/workspace) with exactly one of these policies:
//
// - LEGACY_PORTAL: the existing monolithic website (app/). Unchanged behaviour: any
//   authoritative MAIN_ADMIN or TEACHER identity, every view its role may reach.
// - TEACHER_PORTAL: apps/teacher. Only a real Teacher actor (role and actorRole
//   TEACHER, no Teacher View). Main Admin-only views are outside its route tree.
// - ADMIN_PORTAL: apps/admin. Only a real Main Admin actor; Enter Teacher View stays
//   inside this portal (actorRole MAIN_ADMIN, effective role TEACHER).
//
// This is a UI projection and a defence-in-depth guard only. The Shared API's trusted
// portal audience (TeacherPortalApi / AdminPortalApi), login role checks and every
// route's server authorization remain authoritative. Nothing here is read from a
// header, URL parameter or browser storage.
import { NAVIGATION_MODULES, canAccessNavigationView, isNavigationView } from "./role-navigation.mjs";

// `enforced: false` keeps the legacy website byte-for-byte in behaviour: no extra client guard.
export const LEGACY_PORTAL = Object.freeze({ id: "legacy", label: "", enforced: false, actorRoles: Object.freeze(["MAIN_ADMIN", "TEACHER"]), excludedModules: Object.freeze([]) });
export const TEACHER_PORTAL = Object.freeze({ id: "teacher", label: "Teacher Portal", enforced: true, actorRoles: Object.freeze(["TEACHER"]), excludedModules: Object.freeze(["admin"]) });
export const ADMIN_PORTAL = Object.freeze({ id: "admin", label: "Main Admin Portal", enforced: true, actorRoles: Object.freeze(["MAIN_ADMIN"]), excludedModules: Object.freeze([]) });
export const PORTAL_COMPOSITIONS = Object.freeze({ legacy: LEGACY_PORTAL, teacher: TEACHER_PORTAL, admin: ADMIN_PORTAL });

const ROLES = new Set(["MAIN_ADMIN", "TEACHER"]);

/** Whether an authoritative bootstrap identity may use this portal. */
export function portalAcceptsUser(portal, user) {
  if (!portal || !user) return false;
  if (!portal.enforced) return true;
  if (!ROLES.has(user.role)) return false;
  // Older payloads without actorRole are the actor themselves.
  const actorRole = user.actorRole ?? user.role;
  if (!ROLES.has(actorRole) || !portal.actorRoles.includes(actorRole)) return false;
  // Only a Main Admin actor may carry an effective Teacher View projection.
  if (user.viewingAsTeacher && actorRole !== "MAIN_ADMIN") return false;
  if (actorRole === "TEACHER" && user.role !== "TEACHER") return false;
  return true;
}

/** Whether a view's owning module is outside this portal's route tree for every user. */
export function portalExcludesView(portal, view) {
  return Boolean(portal && isNavigationView(view) && portal.excludedModules.includes(NAVIGATION_MODULES[view]));
}

/** Whether a view is inside this portal's route tree for this user (sidebar projection). */
export function portalAllowsView(portal, user, view) {
  if (!portalAcceptsUser(portal, user) || !isNavigationView(view) || portalExcludesView(portal, view)) return false;
  return canAccessNavigationView(user, view);
}

/** Sign-in message for a session this portal does not serve. */
export function portalRejectionMessage(portal) {
  if (portal?.id === "teacher") return "This account cannot use the Teacher Portal. Main Admin accounts sign in on the Main Admin Portal.";
  if (portal?.id === "admin") return "This account cannot use the Main Admin Portal. Teachers sign in on the Teacher Portal.";
  return "This account cannot use this portal.";
}
