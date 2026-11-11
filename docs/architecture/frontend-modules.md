# Frontend Modules (Phase 1)

Baseline: `98a7bf9fb478e9cea1d780b29d98d0593b4c298a`. Phase 1 of a future Teacher Portal / Main Admin Portal split. It is an internal source-boundary change only: one website, one Worker, unchanged API routes, auth, cookies, schema, Zoom and Google Calendar integrations.

## Boundaries

| Module | Path | Renders for | Contents |
| --- | --- | --- | --- |
| Navigation rules | `lib/role-navigation.mjs` (+ `.d.mts`) | n/a (pure) | View order, labels/titles, view → module ownership, `canAccessNavigationView`, `visibleNavigationViews`, `navigationContext` |
| Shared UI | `components/shared/` | Main Admin and Teacher | `ApplicationSidebar`, `TeacherTimetable` (role prop), `ZoomSchedule` (`currentUser` + server permissions), `ReportsV2`, `navigationItems` + icons |
| Teacher UI | `components/teacher/` | Effective `TEACHER` | `TeacherWeeklyBoard` (Teacher dashboard) |
| Main Admin UI | `components/admin/` | Effective `MAIN_ADMIN` | `TeacherPermanentRemovalMenu` |

Rules:
- `teacher` must not import `admin` and vice versa; `shared` imports neither. Enforced by `tests/role-navigation.test.mjs`.
- Barrels re-export existing component files in place; file paths were not moved because many source-contract tests read them by path.
- Navigation follows the **effective** `user.role`. In Enter Teacher View the server projects `role: "TEACHER"`, `actorRole: "MAIN_ADMIN"`, `viewingAsTeacher`, and the viewed Teacher's `zoomSchedulingEnabled`. Actor-only checks (e.g. Google Calendar impersonation guard, System Recovery) keep using `actorRole` and are enforced on the server.
- Sidebar visibility is a UI projection. In-page render guards in `app/page.tsx` and server authorization remain the enforcement points.

## Navigation rules

| View | Main Admin | Teacher (incl. Teacher View) |
| --- | --- | --- |
| Dashboard, Timetable, Students, Classes, Attendance, History, Reports | yes | yes (server-scoped) |
| Zoom Schedule | yes | only with `zoomSchedulingEnabled` |
| Teachers, Recovery Center | yes | no |
| Settings | no | yes |

## Not extracted yet (Phase 2 candidates)

- `RecoveryCenter` / `SystemRecovery` (admin): depend on page-local `api`/`ApiError`, `EmptyState`; runtime tests slice them from `app/page.tsx`. Move `api` to a shared client module first.
- Teacher Settings view (Google Calendar + QR expiry): inline JSX bound to many `Home` state hooks; needs a props/state boundary.
- Teacher management (`TeacherDetail`, `TeacherAddDialog`, `TeacherEditDialog`, `PermanentDeleteTeacherDialog`) and Main Admin dashboard section.
- ~110 tests assert on `app/page.tsx` source text or slice it by function name; each extraction must migrate those harnesses to the new file.
