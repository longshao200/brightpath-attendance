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

# Phase 4 — Teacher Portal application composition

Baseline: `42da5e6ee32b4e5535315ff254e67368b9fc9ea7`. Source-level separation only. No API route, auth, cookie, schema, migration, Zoom, Google Calendar, R2, Cron or deployment change.

## What moved

| Before | After | Notes |
| --- | --- | --- |
| `app/page.tsx` (3,928 lines, every screen) | `components/workspace/brightpath-workspace.tsx` | Portal-neutral workspace core, text preserved (git rename). Exports `BrightPathWorkspace` plus shared building blocks (`api`, `ApiError`, `StatusPill`, `EmptyState`, `Field`, `ConfirmationDialog`). **Never imports `components/admin`.** |
| Teachers screen, `TeacherDetail`, `TeacherAddDialog`, `TeacherEditDialog`, `PermanentDeleteTeacherDialog`, `RecoveryCenter`, `SystemRecovery`, Teacher handlers, Enter/Return Teacher View, Add Teacher action | `components/admin/main-admin-workspace.tsx` (`mainAdminWorkspace`) | Moved verbatim into one hook that renders fixed slots (`banner`, `headerActions`, `teachersView`, `recoveryView`, `dialogs`). |
| — | `lib/portal-composition.mjs` (+ `.d.mts`) | Portal policy: `LEGACY_PORTAL`, `TEACHER_PORTAL`, `ADMIN_PORTAL`, `portalAcceptsUser`, `portalAllowsView`. |
| `app/page.tsx` | legacy composition | `BrightPathWorkspace` + `LEGACY_PORTAL` + `mainAdminWorkspace`: unchanged legacy behaviour. |
| `apps/teacher/app/page.tsx` → `@/app/page` | `apps/teacher/app/teacher-portal.tsx` | `BrightPathWorkspace` + `TEACHER_PORTAL`, **no admin module**. `page.tsx`, `reports/page.tsx`, `reports/results/page.tsx` compose it. |
| `apps/teacher/app/recover-admin` | removed | Main Admin recovery is not part of the Teacher route tree. |

### Review follow-up: Main Admin Dashboard and dead Admin UI

- The Main Admin Dashboard (summary tiles, Open Attendance, All Lessons with Teacher filter, Recent Attendance, `WeekPickerDialog`, `startDashboardLesson` and its Admin-only derivations) moved verbatim into the Main Admin module (`dashboardView` slot). Its Teacher filter and week-picker state live in the always-mounted module hook, so they persist across navigation exactly as before. Shared Dashboard state (selected week, which drives `load`; busy flag) and the shared exact-occurrence resolver stay in the core and are passed in.
- `RecordDialog`'s `kind === "teacher"` form was unreachable on `main` (`RecordDialog` was only rendered when `dialog !== "teacher"`); it was removed.

### Accepted shared-code exceptions (remain in the core, therefore in the Teacher bundle)

| Code | Why it stays shared |
| --- | --- |
| `post()` handling of Main Admin results (`teacherPermanentlyDeleted` → `applyTeacherPermanentRemoval`, activation/reset link copy, Teacher email notices) | Part of the single mutation pipeline every screen uses; a Teacher never receives these results. Splitting it would fork the pipeline. Pure result handling, no screen or endpoint. |
| Enrol Student entry (`RecordDialog kind="enrol"`, header/Classes buttons gated by `user.role === "MAIN_ADMIN"`) | `enrol_student` is role-neutral on the server (`ensureClassAccess`); Teachers enrol through the shared roster dialog. Only the entry point is role-gated. |
| Student Edit status field (`user.role === "MAIN_ADMIN"`) | Role-projected field inside the shared Student dialog; server authorizes archive. |
| Zoom booking review deep link (`zoomBookingReviewTarget`, Main Admin only) | 4-line role-guarded redirect; the same helper is already used by the shared `ZoomSchedule`. |
| Main Admin labels in shared lists (e.g. `Teacher:` on lessons, Zoom/Class Detail Main Admin branches) | Role projection of shared screens, not separate screens. |
| `lib/portal-composition.mjs` labels/messages for all portals | Policy data only. |


- Portal identity is a compile-time composition prop of each application entry; it is never read from a header, URL parameter or browser storage.
- `TEACHER_PORTAL` renders only a real Teacher actor (`role` and `actorRole` `TEACHER`, no Teacher View). Main Admin-owned views (`teachers`, `recovery`) are outside its route tree; a deep link falls back to Dashboard.
- A bootstrap identity the portal does not serve is never rendered: the core clears it locally and shows Sign In with a portal message. The Shared API (`TeacherPortalApi` audience + login role check) already refuses such sessions; this is defence in depth only.
- Server authorization stays authoritative. Hidden screens are not authorization.

## Verification

- `tests/portal-composition.test.mjs`: policy matrix, Teacher route tree, a static import-graph walk proving the Teacher application never reaches `components/admin`, `app/page.tsx` or `apps/admin`, a guard that the core contains none of the moved Admin screens/markers, and a check that public Student QR / account pages stay standalone.
- `apps/api/tests/frontend.test.mjs` (`npm run test:shared-api`): built Teacher bundle contains none of the 13 Main Admin-only markers (Teachers, Recovery, Teacher View, Main Admin Dashboard); the Admin bundle keeps them.
- Source-contract tests that read the monolith now read the workspace core (path rename) and, for Main Admin features, the Admin module.

# Phase 5 — Main Admin Portal application composition

Stacked on Phase 4 (uses its workspace core and Main Admin module). Source-level only.

| Before | After |
| --- | --- |
| `apps/admin/app/page.tsx` → `@/app/page` (legacy composition) | `apps/admin/app/admin-portal.tsx`: `BrightPathWorkspace` + `ADMIN_PORTAL` + `mainAdminWorkspace`. `page.tsx`, `reports/page.tsx`, `reports/results/page.tsx` compose it. |

- `ADMIN_PORTAL` renders only a Main Admin actor. Enter Teacher View stays inside this portal (actor `MAIN_ADMIN`, effective `TEACHER`) and shows the Teacher navigation projection, exactly as on the legacy website.
- All existing Main Admin features are kept: the Admin entry composes the same Main Admin module as the legacy website; no business logic is duplicated.
- Admin route tree keeps `/activate`, `/reset-teacher`, `/qr` and `/qr-download`: while `TEACHER_PORTAL_BASE_URL` / `PUBLIC_QR_BASE_URL` are unset, Teacher reset and QR links generated by the Main Admin fall back to the Admin origin (`app/api/app/route.ts`, `app/api/qr-download/route.ts`). Removing them is a follow-up once those variables are configured (Phase 6 deployment configuration).
- Tests: Admin import-graph boundary (no `apps/teacher`, `app/page.tsx`), Admin route tree, cross-portal policy checks (`tests/portal-composition.test.mjs`); built Admin bundle keeps every Main Admin marker and the Admin frontend serves the Main Admin Portal sign-in (`apps/api/tests/frontend.test.mjs`).
