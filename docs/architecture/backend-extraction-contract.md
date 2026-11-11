# Phase 3B-0 — Backend Extraction Contract

**Status:** proposal for independent review. Documentation and read-only source analysis only.

No application code, schema, migration, Worker configuration, workflow, secret, DNS, OAuth registration or runtime resource was changed or used. Phase 3B-1 (implementation) needs separate review and user approval.

| Item | Value |
| --- | --- |
| Source analysed | `origin/main` **`2ca47056ba6865f081c431c7d1cd82f3e92d7944`** (PR #314 merge), verified before branching |
| Branch | `docs/backend-extraction-contract` |
| Inputs | `AGENTS.md`; `docs/qa/change-impact-map.md`; `docs/architecture/frontend-modules.md`, `portal-split-spike-report.md`, `real-api-build-proof.md`; the Notion *Phase 2 Architecture Specification*, including the *Phase 2B Real Portal Architecture & API Separation Contract* and the 2026-11-11 Phase 3B-0 approval (read live through the Notion connector, page edited 2026-11-11 15:18 UTC) |

**Evidence labels used throughout:**
- **Verified:** read in the source at the SHA above. For permissions, the guard was traced through the helper it calls.
- **Inferred:** follows from verified code, but no running system confirmed it.
- **Unverified:** depends on deployed configuration, Cloudflare platform behaviour or a product decision that was not observable here.

Line references (`L123`) are to files at that SHA.

---

## 1. Executive architecture decision

**Recommended target (unchanged from the Phase 2B contract):** three Workers and one business database.

| Worker | Owns | Never owns |
| --- | --- | --- |
| **Teacher Frontend** | Teacher pages, static assets, `/_vinext/image` (own `ASSETS`/`IMAGES`), the public `/qr` page, the `/api/*` proxy to the `TeacherPortalApi` binding | Database, provider secrets, Cron, Durable Objects |
| **Main Admin Frontend** | Admin pages including Enter Teacher View, assets, `/_vinext/image`, the `/api/*` proxy to the `AdminPortalApi` binding | Database, provider secrets, Cron, Durable Objects |
| **Shared API** (private: no routes, no `workers.dev`) | All 28 `app/api/**` handlers, `worker/index.ts` middleware, authentication, Hyperdrive → Supabase PostgreSQL, Zoom accounts 1 and 2, Google OAuth and sync, Resend email, R2 `SYSTEM_BACKUPS`, `TeacherUpdates` Durable Object, the single Cron | UI |

**Key decisions this contract asks reviewers to approve:**

1. **Zero-duplication extraction.** The API app re-exports the existing handlers (`export { GET } from "@/app/api/…/route"`) and wraps the unchanged `worker/index.ts` default export in the `TeacherPortalApi` and `AdminPortalApi` entrypoints. Phase 3A proved this locally for 4 routes.
2. **Portal identity is structural, not a header.** It comes from which named entrypoint the request arrived through. Client `x-brightpath-portal|audience|actor|role*` headers are stripped; `x-brightpath-mutation-id` is preserved.
3. **Portal audience is added to sessions, additively.** `auth_sessions.portal_audience` takes `LEGACY` (the default for all existing and legacy-Worker sessions), `TEACHER` or `ADMIN`. Enforcement happens in `getUser`, gated by the entrypoint context, so the legacy Worker's behaviour is unchanged (§5).
4. **Enter Teacher View stays in the Admin portal with exactly today's semantics** (§6). No new `actorRole` restrictions are added to `/api/app` in this programme.
5. **Durable Object: bind first, transfer later.** The API Worker first binds to the *existing* `TeacherUpdates` namespace in `brightpath-attendance-staging` through a cross-script binding (`script_name`), so there is no state movement. A namespace transfer is a separate, later step with its own runbook (§8).
6. **Exactly one Cron owner at any time**, switched with a two-deploy handover (§9).
7. **The legacy monolith stays deployed and is the rollback target** until two-portal Staging QA passes and the user approves cut-over.

---

## 2. Full API route matrix (28 handlers, all verified)

Legend:
- **Auth:** `requireUser` = valid session; `getUser` = optional session; *public* = no session.
- **MA** = Main Admin (effective `role=MAIN_ADMIN`). **T** = Teacher actor. **TV** = Main Admin in Enter Teacher View (`actorRole=MAIN_ADMIN`, effective `role=TEACHER`, `viewingAsTeacher` set).
- **"Team"** = the Class team: `classes.teacher_id` or a `class_teachers` row.

Every route uses the database through `getDb()` → `lib/database.ts` (Hyperdrive/PostgreSQL in Staging). "Bindings" lists additional environment needs.

| # | Route | Methods | Auth / guard (verified) | MA | T | TV | Writes / side effects | External | Bindings / env |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `/api/app` | GET, POST | `requireUser`; POST per action (§3) | All data | Team-scoped | As the viewed Teacher | **GET writes for effective TEACHER** (L514–540): activates `PENDING_ACTIVATION` teacher, re-links orphaned Classes. This also runs in TV. POST: 50 actions | Zoom, Google, Resend (per action) | `HYPERDRIVE`, `BRIGHTPATH_DATABASE`, Zoom/Google/Resend secrets, `APP_BASE_URL`; `waitUntil` |
| 2 | `/api/auth/account-recovery` | POST | *public*; per-purpose token; cookie cooldown | n/a | n/a | n/a | Tokens, password, `session_version++`, **deletes all of the account's `auth_sessions`**, audit; sends email | Resend | `APP_BASE_URL`, `RESEND_API_KEY`, `PASSWORD_RESET_FROM_EMAIL`, `ENVIRONMENT=staging` |
| 3 | `/api/auth/activate` | POST | *public*; activation token | n/a | n/a | n/a | Creates TEACHER account, activates teacher, re-links Classes, consumes token. **Does not create a session** | — | — |
| 4 | `/api/auth/forgot-password` | POST | *public*; generic response | n/a | n/a | n/a | Reset token, sends email. Uses PostgreSQL-only `INTERVAL` | Resend | as #2 |
| 5 | `/api/auth/login` | POST | *public*; password | Creates session | Creates session; activates pending teacher, re-links Classes | n/a | `auth_sessions` insert, `Set-Cookie brightpath_session`. **No role restriction**. Returns raw `error.message` on 500 | — | `MAIN_ADMIN_INITIAL_PASSWORD` (bootstrap only) |
| 6 | `/api/auth/logout` | POST | none (cookie optional) | ✓ | ✓ | ✓ (also ends admin session) | Deletes the *current* session row; clears cookie. **Does not clear `brightpath_teacher_view`** | — | — |
| 7 | `/api/auth/me` | GET | `getUser` (401 `{user:null}` if none) | ✓ | ✓ | `role=TEACHER`, `actorRole=MAIN_ADMIN`, `viewingAsTeacher` | none | — | — |
| 8 | `/api/auth/recover-admin` | POST | *public*; `MAIN_ADMIN_RECOVERY_TOKEN` (constant-time compare, single use) | n/a | n/a | n/a | Resets **the hard-coded `HO SHAOLONG` Main Admin**, deletes all sessions | — | `MAIN_ADMIN_RECOVERY_TOKEN` |
| 9 | `/api/auth/reset-password` | POST | *public*; reset token | n/a | n/a | n/a | Password, `session_version++`, deletes all sessions, audit. PostgreSQL-only writable CTE | — | `ENVIRONMENT=staging` gate |
| 10 | `/api/auth/reset-teacher` | POST | *public*; activation-table token | n/a | n/a | n/a | Teacher password, deletes all sessions, audit | — | — |
| 11 | `/api/auth/teacher-view` | POST, DELETE | `requireUser`; POST needs `actorRole=MAIN_ADMIN` and not already viewing; DELETE needs `actorRole=MAIN_ADMIN` | Sets / clears `brightpath_teacher_view` | 403 | POST 403 (already viewing); DELETE ✓ | Cookie only (signed: `sha256(token:teacherId:teacher-view)`) | — | — |
| 12 | `/api/google-calendar` | GET, PATCH | `requireCalendarTeacher`: actor TEACHER, effective TEACHER, `teacherId`, **not** TV | 403 | ✓ (own connection) | **403** | PATCH: preference + `waitUntil` resync of the teacher's lessons | Google (PATCH) | Google secrets |
| 13 | `/api/google-calendar/callback` | GET | `consumeOauthState` (state bound to account + teacher + session hash, single use) + `requireCalendarTeacher` | 403 | ✓ | 403 | Token exchange, upsert connection, `waitUntil` resync; redirects to `/?view=settings` on **the request origin** | Google | `GOOGLE_CLIENT_ID/SECRET`, `GOOGLE_CALENDAR_REDIRECT_URI` (exact) |
| 14 | `/api/google-calendar/connect` | GET | `createOauthState` → `requireCalendarTeacher` | 403 | ✓ (302 to Google) | 403 | OAuth state row | Google (redirect) | as #13 |
| 15 | `/api/google-calendar/disconnect` | POST | `requireCalendarTeacher` | 403 | ✓ | 403 | Revokes the token at Google; deletes the connection | Google | — |
| 16 | `/api/internal/zoom-connectivity` | POST | `ENVIRONMENT=staging`; MA **actor**, not TV; same-Origin; JSON; explicit confirmation | ✓ | 403 | 403 | Creates and deletes a test Zoom meeting | Zoom | Zoom secrets |
| 17 | `/api/qr-download` | GET, POST | `requireUser` + `classAccess` (team **or the lesson's substitute**) | ✓ | ✓ | ✓ (viewed teacher) | POST issues QR credentials; `action:start` starts attendance (the middleware captures updates). **QR URLs use `request.url` origin** | — | — |
| 18 | `/api/qr-settings` | GET, POST | `requireUser`; needs `teacherId` | 403 (no `teacherId`) | ✓ own | ✓ **edits the viewed teacher's QR expiry** | `teachers.qr_expiry_minutes` | — | — |
| 19 | `/api/qr` | GET, POST | *public*; QR token + window + revision + enrolment guards | n/a | n/a | n/a | POST records Student attendance (Present). The middleware captures `set_attendance` updates | — | — |
| 20 | `/api/recovery` | GET, POST | effective MA **and** actor MA | ✓ | 403 | 403 | Restore snapshot; `waitUntil` Google resync | Google | — |
| 21 | `/api/reports` | GET | `requireUser`; scoping inside `reports-v2` | All | Team-scoped | As viewed teacher | none | — | — |
| 22 | `/api/reports/excel` | GET | `requireUser`; `classRosterReport` scoping | ✓ | Team | As viewed teacher | none (XLSX bytes) | — | — |
| 23 | `/api/reports/pdf` | GET | `requireUser`; Teacher-type report MA only (L43); Teacher SQL scoping | ✓ | Team; teacher report 403 | As viewed teacher; teacher report 403 | none (PDF bytes) | — | — |
| 24 | `/api/system-recovery` | GET, POST | MA, actor MA, **not** TV (explicit) | ✓ | 403 | 403 | Create / restore recovery points | R2 | `SYSTEM_BACKUPS`, `APPLICATION_VERSION` |
| 25 | `/api/test-jobs` | POST | `ENVIRONMENT=test` only; same-Origin; effective MA | test only | 403 | 403 | Test manual jobs | — | test bindings |
| 26 | `/api/zoom-hosts` | GET | effective MA **and** actor MA | ✓ | 403 | 403 | none | Zoom (account 1 users) | Zoom secrets |
| 27 | `/api/zoom-import` | GET, POST | GET: MA, or T/TV with `zoom_scheduling_enabled` of the (viewed) teacher. POST: MA effective + actor. `?qa=` diagnostic: staging flag + expiry + **hard-coded legacy origin** + MA actor, not TV | ✓ | GET ✓ if flag; POST 403 | GET ✓ if viewed teacher's flag; POST 403 | POST inserts an `IGNORED` mapping | Zoom (both accounts) | Zoom secrets, `ZOOM_OCCURRENCE_QA_*` |
| 28 | `/api/zoom-schedule` | GET, POST | `requireUser` + `authorize()` (MA, or teacher with flag), except `lifecycle_status`. POST: `submit` (team booking), `approve`/`reject` effective MA only, `cancel`/`meeting_link`/`lifecycle_status` team (`canAccessZoomClass`) | ✓ `canApprove` | ✓ if flag | ✓ if viewed teacher's flag; approve/reject 403 | Booking requests; approve creates a Zoom meeting and syncs Google; submit emails the admin | Zoom, Google, Resend | Zoom/Google/Resend secrets |

**Worker-level endpoints that are not `app/api` routes (verified in `worker/index.ts`):**
- `/api/updates`: WebSocket. Requires `Origin === request.url origin` and `requireUser`; subscribes to `TEACHER_UPDATES.getByName(user.id)` with a 60 s lease.
- Mutation capture for `POST /api/qr`, `/api/qr-download` (`start`), `/api/app` and `/api/zoom-schedule`.
- `/_vinext/image`.
- `scheduled()`.

**Request/response contracts (verified, common to all routes):**
- JSON bodies; errors are `{"error": string}` with 400/401/403/404/409/410/415/500/502/503.
- `Cache-Control: private, no-store` on authenticated reads.
- Binary responses (PDF, XLSX) carry `Content-Disposition`.
- Cookie names `brightpath_session` and `brightpath_teacher_view`, with `Path=/; HttpOnly; Secure; SameSite=Lax`, no `Domain`, 14 days.
- Thrown `Response` objects are the auth-error mechanism (`requireUser`).

---

## 3. `/api/app` POST — 50-action permission matrix (manually traced)

Rows 14 and 15 correct the Phase 3A keyword heuristic, which flagged Zoom/email for `edit_teacher` and `restore_teacher`; neither calls a provider. This was traced by reading every `case` branch (L862–L2500) and its helpers: `ensureClassAccess` (L216), `ensureLessonAttendanceAccess` (L225 → class team), `ensureClassLifecycleAccess` (L236: ACTIVE/REMOVED/ARCHIVED, team), `ensureStudentAccess` (L248: **existence only**), `lib/student-bulk-*`, `lib/shared-session-projection.ts`, `lib/qr-reset.ts`, `lib/lesson-qr.ts` and `sessionRosterSql` (L296). It supersedes the Phase 3A regex inventory.

**TV rule (verified):** `/api/app` never reads `actorRole` or `viewingAsTeacher`. Therefore:
- The 10 actions guarded by `user.role !== "MAIN_ADMIN"` are **denied in TV**, because the effective role is TEACHER.
- Every other action **runs as the viewed Teacher**, with that Teacher's `teacherId`.
- `lib/student-bulk-operations.ts` alone uses `actorRole ?? role` for its account guard, but it still scopes Classes by the effective role. Verified.

**Shared Students rule (verified, intended):** `archive_student`, `edit_student` and `permanent_delete_student` are role-neutral by design. `tests/final-product-polish.test.mjs` asserts "shared Students are role-neutral…", and `docs/student-bulk-permanent-removal.md` says "Students remain shared centre-wide records".

| # | Action | Verified access check | MA | T | TV | Writes / side effects | Providers / `waitUntil` | Proposed portal (for review) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `add_student` | T with `classId`: `ensureClassAccess`; without a Class: any signed-in user | ✓ | ✓ | ✓ | students (+ enrolment) | — | Both |
| 2 | `archive_student` | `ensureStudentAccess` (existence) — shared rule | ✓ | ✓ any Student | ✓ | Archive, end enrolments, drop pending records | — | Both |
| 3 | `bulk_students` | helper: role ∈ {MA, T}; account guard (`actorRole ?? role`); enrol/remove modes add class-team SQL | ✓ | ✓ team | ✓ viewed team | Bulk enrol/remove/archive with receipts | `waitUntil` continuation | Both |
| 4 | `student_bulk_status` | same helper, check-only | ✓ | ✓ | ✓ | May resume an accepted operation | `waitUntil` | Both |
| 5 | `bulk_permanent_remove_students` | helper role ∈ {MA, T}; shared rule | ✓ | ✓ | ✓ | Permanent delete with recovery snapshots + receipts | `waitUntil` | Both |
| 6 | `student_removal_supersession_status` | helper (account bound to the operation) | ✓ | ✓ | ✓ | read | — | Both |
| 7 | `student_removal_status` | helper; T results limited to team Classes (`classScope`) | ✓ | ✓ | ✓ | read (may finalize receipts) | `waitUntil` | Both |
| 8 | `permanent_delete_student` | `ensureStudentAccess` (existence) — shared rule | ✓ | ✓ | ✓ | Recovery snapshot, then delete | — | Both |
| 9 | `edit_student` | `ensureStudentAccess` (existence) — shared rule | ✓ | ✓ | ✓ | Update; may archive | — | Both |
| 10 | `add_teacher` | effective MA | ✓ | 403 | **403** | Teacher + activation token; access email | Resend | Admin |
| 11 | `copy_activation_link` | effective MA | ✓ | 403 | 403 | New activation token; link uses `APP_BASE_URL` | — | Admin |
| 12 | `resend_activation_email` | effective MA | ✓ | 403 | 403 | Email | Resend | Admin |
| 13 | `reset_teacher_password` | effective MA | ✓ | 403 | 403 | Token; **URL built from `request.url` origin** (L1011) | — | Admin |
| 14 | `edit_teacher` | effective MA | ✓ | 403 | 403 | Teacher profile and `zoom_scheduling_enabled` (DB only) | — | Admin |
| 15 | `restore_teacher` | effective MA | ✓ | 403 | 403 | `restoreTeacherAccess`: Teacher and account status, re-link Classes (DB only) | — | Admin |
| 16 | `delete_teacher` | effective MA (legacy alias, same branch as #17) | ✓ | 403 | 403 | as #17 | — | Admin |
| 17 | `remove_teacher` | effective MA | ✓ | 403 | 403 | Disable Teacher; unassign active Classes (confirmation required); consume activation tokens; **delete the Teacher's `auth_sessions`** | — | Admin |
| 18 | `preview_permanent_delete_teacher` | effective MA | ✓ | 403 | 403 | read | — | Admin |
| 19 | `permanent_delete_teacher` | effective MA | ✓ | 403 | 403 | Irreversible removal | — | Admin |
| 20 | `add_class` | T: assigned to self (`teacherId`); Zoom import needs the T flag; Zoom host choice MA only; existing class (import retry) `ensureClassAccess` | ✓ | ✓ self | ✓ **assigned to viewed teacher** | Class, slots, lessons, mappings | Zoom, Google | Both |
| 21 | `edit_class` | `ensureClassAccess`; T keeps the current teacher | ✓ | ✓ team | ✓ | Class, slots, future lessons | Zoom, Google | Both |
| 22 | `sync_saved_class_zoom` | `ensureClassAccess` | ✓ | ✓ | ✓ | Provider reconciliation | Zoom | Both |
| 23 | `retry_zoom_class_setup` | `ensureClassAccess`; host selection MA only | ✓ | ✓ (no host) | ✓ (no host) | Provider setup | Zoom | Both |
| 24 | `reconcile_zoom_class_provider` | `ensureClassAccess` | ✓ | ✓ | ✓ | Provider reconciliation | Zoom | Both |
| 25 | `void_empty_class_sessions` | `ensureClassLifecycleAccess` | ✓ | ✓ team | ✓ | Void empty sessions | — | Both |
| 26 | `class_lifecycle_status` | inline team SQL (any status) | ✓ | ✓ | ✓ | read | Google status | Both |
| 27 | `remove_class` | `ensureClassLifecycleAccess` — **Teacher team members may remove** | ✓ | ✓ team | ✓ | Archive/remove with provider cleanup | Zoom, Google | Both (review) |
| 28 | `restore_class` | `ensureClassLifecycleAccess` | ✓ | ✓ team | ✓ | Restore with provider re-creation | Zoom, Google | Both (review) |
| 29 | `set_lesson_calendar_sync` | class + lesson team | ✓ | ✓ | ✓ (uses viewed teacher's stored Google connection) | Preference + sync | Google, `waitUntil` | Both |
| 30 | `retry_calendar_sync` | class + lesson team | ✓ | ✓ | ✓ | Sync | Google | Both |
| 31 | `permanent_delete_class` | `ensureClassLifecycleAccess` — **Teacher team members may permanently delete** | ✓ | ✓ team | ✓ | Recovery snapshot, delete, provider cleanup | Zoom, Google | Both (review) |
| 32 | `enrol_student` | `ensureClassAccess` + inline team SQL | ✓ | ✓ | ✓ | Enrolment | — | Both |
| 33 | `remove_enrolment` | `ensureClassAccess` | ✓ | ✓ | ✓ | End enrolment | — | Both |
| 34 | `class_roster` | `ensureClassAccess` | ✓ | ✓ | ✓ | read (Phase 3A executed) | — | Both |
| 35 | `search_students` | `ensureClassAccess`; searches the shared directory | ✓ | ✓ | ✓ | read (Phase 3A executed) | — | Both |
| 36 | `schedule_lesson` | `ensureClassAccess` | ✓ | ✓ | ✓ | Replacement / Extra / Substitute lesson | Zoom, Google, `waitUntil` | Both |
| 37 | `edit_scheduled_lesson` | class; T also lesson team | ✓ | ✓ | ✓ | Edit occurrence | Zoom, Google, `waitUntil` | Both |
| 38 | `ensure_regular_occurrence` | `ensureClassAccess` | ✓ | ✓ | ✓ | Materialize a Regular occurrence | — | Both |
| 39 | `lesson_cancellation_state` | `ensureClassAccess` | ✓ | ✓ | ✓ | read | Zoom state | Both |
| 40 | `cancel_lesson` | class; T also lesson team (incl. the original Regular for Replacements) | ✓ | ✓ | ✓ | Exact-occurrence cancel | Zoom, Google, `waitUntil` | Both |
| 41 | `restore_lesson` | class; T also lesson team (incl. the Replacement) | ✓ | ✓ | ✓ | Restore occurrence | Zoom, Google, `waitUntil` | Both |
| 42 | `start_session` | lesson or class team + inline team SQL | ✓ | ✓ | ✓ | Attendance session, QR. **QR URL from `request.url` origin** (L2224) | Google | Both |
| 43 | `edit_session` | class team (source and target) | ✓ | ✓ | ✓ | Retarget session | Google | Both |
| 44 | `refresh_shared_sessions` | helper role ∈ {MA, T} + team SQL | ✓ | ✓ | ✓ | read | — | Both |
| 45 | `session_roster` | `sessionRosterSql` team scope (no substitute clause) | ✓ | ✓ | ✓ | read | — | Both |
| 46 | `deactivate_qr` | `resetLessonQr`: team **or lesson substitute** | ✓ | ✓ (+ substitute) | ✓ | Revoke QR | — | Both |
| 47 | `set_attendance` | inline team SQL (OPEN session) | ✓ | ✓ | ✓ | Attendance records + audit | — | Both |
| 48 | `save_lesson_note` | inline team SQL (OPEN session), optimistic compare | ✓ | ✓ | ✓ | Lesson note + audit | — | Both |
| 49 | `edit_closed_attendance` | `ensureClassLifecycleAccess` (team, incl. archived Classes) | ✓ | ✓ | ✓ | Correct CLOSED attendance + audit | — | Both |
| 50 | `close_session` | T: lesson team; MA: class | ✓ | ✓ | ✓ | Finalize attendance | — | Both |

**Unknown action:** 400 `{"error":"Unknown action."}` (verified in Phase 3A execution).

**Items that need an explicit product decision before the portal matrix is final. None are changed by this contract.**
- **A.** Teacher-team members may `remove_class`, `restore_class` and `permanent_delete_class` (verified). Is that intended for the Teacher portal?
- **B.** TV acts as the viewed Teacher for 40 actions, including writes such as attendance, notes, cancellations and Class edits, and the `GET /api/app` bootstrap writes. This is current behaviour; the Phase 2B contract says to preserve it.
- **C.** Substitute teachers reach QR helpers (`authorizedQrLesson`, `resetLessonQr`, `qr-download`) but not `ensureClassAccess` actions. This is a verified difference; whether it is intended is unverified.
- **D.** `add_student` without a Class, and the shared-Student mutations, are role-neutral by design (verified by test).

---

## 4. Backend dependency graph

```
                       ┌─────────────────────── worker/index.ts (middleware) ───────────────────────┐
 portal entrypoint ───►│ /api/updates WS auth ─► TEACHER_UPDATES (DO, per account id)                │
 (TeacherPortalApi /   │ capture: captureUpdateRecipients ─► withDatabaseUpdates (AsyncLocalStorage)│
  AdminPortalApi)      │   └► ctx.waitUntil(publishCommittedUpdate ─► TEACHER_UPDATES.notify)       │
                       │ /_vinext/image (ASSETS/IMAGES)   ◄── moves to each Frontend Worker         │
                       │ vinext app router ─► app/api/**/route.ts (28)                              │
                       │ scheduled(): finalizeDueQrAttendance, processDueReminders,                 │
                       │              maintainRegularLessonWindow, createSystemRecoveryPoint (R2)   │
                       └────────────────────────────────────────────────────────────────────────────┘
 app/api/** ─► lib/server-auth.ts (getUser/requireUser, cookies) ─► lib/database.ts ─► observeDatabase
                                                                       ├► PostgresD1Database (pg, HYPERDRIVE)
                                                                       ├► D1 (DB) legacy/local
                                                                       └► guarded test adapter (ENVIRONMENT=test)
 business services (lib/*): class lifecycle, regular-lesson-materialization, attendance-*, lesson-qr,
   qr-reset, student-bulk-*, recovery, system-recovery, reports-v2, teacher-permanent-removal …
 providers: lib/zoom-api.ts (api.zoom.us, zoom.us OAuth; accounts 1 and 2) ◄─ zoom-class-sync, zoom-lifecycle-v3,
            zoom-one-off-booking, zoom-restore-provider, zoom-booking-*, zoom-connectivity-test
            lib/google-calendar-oauth.ts / google-calendar-sync.ts (googleapis.com, oauth2, openidconnect)
            lib/password-reset-email.ts, teacher-access-email.ts, email-notifications.ts (api.resend.com)
```

**Runtime-context coupling (verified).** These modules import `cloudflare:workers` (`env`, `waitUntil`, `DurableObject`) and must run inside the API Worker isolate:
- `lib/server-auth.ts`, `lib/database.ts`, `lib/zoom-api.ts`
- `lib/google-calendar-oauth.ts`, `lib/google-calendar-sync.ts`
- `lib/password-reset-email.ts`, `lib/qr-reset.ts`, `lib/teacher-updates-object.ts`, `lib/test-provider-network.ts`
- 10 route files

`AsyncLocalStorage` carries the commit observer (`database-update-context.ts`). Phase 3A confirmed it survives `waitUntil`.

**What can move as one unit:** all of `app/api/**` and `lib/**`. They are already bundled by the API-only build without modification, so they move by re-export, not by file moves. Modules with **no** runtime coupling (`*.mjs` pure helpers, `reports-v2-model`, `lesson-time`, etc.) are safe to share with the frontends; several already are.

**What must stay together in one Worker:**
- `worker/index.ts` middleware, `TEACHER_UPDATES`, the Cron handler and the `HYPERDRIVE` and `SYSTEM_BACKUPS` bindings. Publication needs the Durable Object binding and the same database.
- Provider secrets, with the routes that use them.

**Frontends need only:** pure `*.mjs` helpers, UI components, `/_vinext/image` with their own assets, and the `/api` proxy.

---

## 5. Authentication and portal audience proposal (no migration executed)

### 5.1 Schema (proposal)

Additive, identical intent in both schema paths.

| Path | Change |
| --- | --- |
| PostgreSQL `drizzle-postgres/00NN_auth_session_portal_audience.sql` | `ALTER TABLE brightpath.auth_sessions ADD COLUMN portal_audience text NOT NULL DEFAULT 'LEGACY' CHECK (portal_audience IN ('LEGACY','TEACHER','ADMIN'));` |
| SQLite `drizzle/00NN_…sql` | Same column with `DEFAULT 'LEGACY'` (SQLite `ALTER TABLE … ADD COLUMN … CHECK` is allowed for a constant default) |
| `db/schema.ts`, `db/schema.postgres.ts` | `portalAudience` column |

Existing rows become `LEGACY` through the default. No backfill job is needed, and the legacy monolith's `INSERT` (L52 of `server-auth.ts`, which omits the column) keeps producing `LEGACY`.

### 5.2 Behaviour

`getUser` receives the entrypoint portal from the request context: `null` on the legacy Worker, `TEACHER` or `ADMIN` on the API Worker.

| Situation | Rule |
| --- | --- |
| Legacy Worker (portal = `null`) | **Unchanged.** Accepts every audience. No code path differs |
| Login via the Teacher portal | Only an actual `role=TEACHER` account whose teacher is ACTIVE or PENDING_ACTIVATION (today's login rules) → session `TEACHER`. A MAIN_ADMIN gets 403 *without* a session row |
| Login via the Admin portal | Only `role=MAIN_ADMIN` → session `ADMIN`. A TEACHER gets 403 |
| Request via `TeacherPortalApi` | Accept `TEACHER` sessions. `LEGACY` is accepted only during the transition window, behind an explicit flag (default **off** in new Staging). `ADMIN` → 401 |
| Request via `AdminPortalApi` | Accept `ADMIN` (+ `LEGACY` with the same flag). `TEACHER` → 401. The Teacher View cookie remains valid **only** on ADMIN sessions (it is already signed with the session token) |
| Logout | Unchanged: deletes the current session row only. Recommended addition: clear `brightpath_teacher_view` too (today it is left; harmless because the signature is tied to the deleted token) |
| Revocation / password reset / account recovery / admin recovery / `remove_teacher` | Unchanged: delete **all** of the account's sessions, every audience (reset routes also bump `session_version`) |
| Activation (`/api/auth/activate`) | Creates no session; unchanged. The user then logs in on the Teacher portal |
| Direct API calls | Impossible without a binding (no routes). Within a binding, audience + role + existing per-route guards all apply |
| Public routes (`/api/qr`, recovery and reset routes, activate) | No session needed; reachable through both proxies, but the Teacher portal is canonical (§10) |

**Error contract:** an audience mismatch returns the existing 401 `{"error":"Please sign in."}`, so no account information leaks.

---

## 6. Teacher View compatibility contract (preserve exactly)

All verified in `lib/server-auth.ts` L72–108 (`getUser`) and the routes in §2 and §3.

- **Entry and exit:** `POST /api/auth/teacher-view` (actor MA, not already viewing, ACTIVE teacher) sets `brightpath_teacher_view=<teacherId>.<sha256(sessionToken:teacherId:teacher-view)>`; `DELETE` clears it.
- **Projection:**
  - `actorRole=MAIN_ADMIN`, `role=TEACHER`, `teacherId=<viewed>`, `viewingAsTeacher={id,name}`
  - `zoomSchedulingEnabled` is the viewed teacher's flag
  - a forged or mismatched signature falls back to plain MA (Phase 3A verified)
- **Allowed as the viewed Teacher:** every route and action whose guard uses the effective role or `teacherId`. That is the 40 `/api/app` actions not in §3 rows 10–19, plus `GET /api/app` (including its bootstrap writes), reports, QR download and settings, Zoom Schedule (viewed teacher's flag), Zoom import GET (same), and `/api/updates`.
- **Denied in TV:**
  - **Effective-role check:** `/api/app` rows 10–19, Zoom Schedule `approve`/`reject`, `/api/zoom-import` POST, `/api/zoom-hosts`, `/api/recovery`, teacher-type PDF reports.
  - **Explicit `viewingAsTeacher` or actor check:** `/api/system-recovery`, `/api/internal/zoom-connectivity`, the Zoom import QA diagnostic, and all Google Calendar OAuth routes (`requireCalendarTeacher`).
  - `POST /api/auth/teacher-view` while already viewing.
- **Google Calendar:** TV can never connect, disconnect, view or change the teacher's OAuth connection. TV-initiated lesson syncs (`set_lesson_calendar_sync`, `retry_calendar_sync`, lesson lifecycle) use the viewed teacher's stored connection. That is current behaviour, kept.
- **In the split:** TV exists only on the Admin portal (ADMIN session). The Teacher portal never accepts a TV cookie, because it cannot hold an ADMIN session. No cross-host impersonation token.

---

## 7. Database and migration proposal

- **Ownership:** only the API Worker binds `HYPERDRIVE` (Staging id `47275361…` from `wrangler.staging.jsonc`, verified). Frontends get no database binding. One Supabase project and the `brightpath` schema; no second database.
- **Migrations:** only §5.1, reviewed and run once by the existing `migrate-staging.yml` path after explicit approval. It is backward compatible, so the legacy Worker runs before and after it. No other schema change is needed for the split.
- **D1/SQLite drift (verified in Phase 3A):**
  - `drizzle/` lacks `teachers.last_login_at` and `classes.calendar_sync_enabled`, so `GET /api/app` and `GET /api/zoom-schedule` fail on D1.
  - Several routes are PostgreSQL-only by SQL (`forgot-password` `INTERVAL`, `reset-password`/`account-recovery` writable CTEs; verified).
  - Proposal for decision: **declare PostgreSQL the only supported runtime database** for Staging and Production. Keep SQLite only for unit tests that already use it. Do not "fix" the drift silently.
  - If D1 must remain supported, that is a separate migration task.
- **Test-environment adapter:** the `ENVIRONMENT=test` guarded path stays with the API Worker unchanged.

---

## 8. Durable Object runbook — `TeacherUpdates`

**Current state (verified):**
- Class `TeacherUpdates` (`lib/teacher-updates-object.ts`) is exported by `worker/index.ts`.
- Binding `TEACHER_UPDATES` is in `brightpath-attendance-staging`, migration tag `teacher-updates-v1` (`new_sqlite_classes`).
- One object per account id. Storage holds only `update_revision(revision, epoch)`.
- Sockets carry a lease attachment; an alarm closes expired leases.

**Impact of state loss (verified in `lib/teacher-update-client.mjs` L24–27):** a changed `epoch` makes clients run a full `reconcile('reconnect')`. Losing the namespace costs one full refresh per connected client, not data loss. This lowers but does not remove the transfer risk: open sockets drop.

**Stage DO-1 (recommended first, no state movement):**
- The API Worker binds `{ "name": "TEACHER_UPDATES", "class_name": "TeacherUpdates", "script_name": "brightpath-attendance-staging" }`.
- The legacy Worker keeps owning and exporting the class.
- Both Workers then address the *same* objects. Publication from either reaches the same sockets.
- Rollback = remove the binding from the API Worker.
- **Unverified:** cross-script binding behaviour with `getByName`, RPC `notify()` and WebSocket `fetch` on the real platform. Validate in isolated Staging first.

**Stage DO-2 (later, only after the legacy Worker is retired):**
1. Freeze deploys of both Workers.
2. Deploy the API Worker with migration `{ "tag": "teacher-updates-transfer-v1", "transferred_classes": [{ "from": "TeacherUpdates", "from_script": "brightpath-attendance-staging", "to": "TeacherUpdates" }] }` and its own binding (no `script_name`).
3. Deploy the legacy Worker *without* the class export and binding (or delete it), per Cloudflare's transfer sequence.
4. Verify:
   - existing objects keep their `epoch` (clients do **not** reconcile)
   - new sockets lease and renew
   - publication works

- **Reverse transfer / rollback:** the mirror `transferred_classes` migration from the API Worker back to the legacy script, with the same freeze. Practise it on an isolated Staging pair first.
- **Owner of each step:** an operator with Cloudflare access, after user approval. Never automatic.

**Unverified:** exact current Cloudflare transfer semantics for SQLite-backed classes. The Notion contract cites the Cloudflare Durable Object migration docs, which could not be re-read from this session's network.

---

## 9. Cron ownership plan

**Current (verified):**
- `brightpath-attendance-staging` has `crons: ["* * * * *"]`.
- `scheduled()` runs attendance finalization every minute.
- On staging + postgres it also runs reminders and Regular-lesson materialization (minute % 5) and R2 backups (minute % 30).

**Rule: exactly one Worker per environment has a non-empty `crons`.**

| Step | Legacy Worker | API Worker |
| --- | --- | --- |
| 1. API Worker first deployed | `["* * * * *"]` (owner) | `[]` (`scheduled()` present but unreachable) |
| 2. Handover deploy A | Deploy with `crons: []`; confirm in the dashboard / `wrangler triggers` that no schedule remains | still `[]` |
| 3. Handover deploy B (within one minute, or accept one skipped minute) | `[]` | `["* * * * *"]` |
| 4. Verify | No duplicates: `system_recovery_points`, reminders and finalization logged once per period | Owner |
| Rollback | Reverse order: API `[]` first, then legacy `["* * * * *"]` | |

**Why gaps are safe:** finalization and materialization are idempotent and catch up on the next run (inferred from the existing due-time queries). **Overlap is not safe** (duplicate reminders and backups), which is why "disable first, enable second" is the required order.

---

## 10. Cloudflare Worker deployment design

**Service Bindings (proposal):**

```jsonc
// teacher frontend
"services": [{ "binding": "API", "service": "brightpath-api-staging", "entrypoint": "TeacherPortalApi" }]
// admin frontend
"services": [{ "binding": "API", "service": "brightpath-api-staging", "entrypoint": "AdminPortalApi" }]
// api: "workers_dev": false, no routes; default export returns 404
```

**Forwarding (Phase 2A + 3A evidence):**
- Pass the original `Request` (URL, Host, Origin, Cookie, method, query, body, abort signal).
- Return the upstream `Response` unchanged, including multiple `Set-Cookie`, status, `Content-Type`, `Content-Disposition` and `Cache-Control`.
- Strip only identity headers.
- Catch thrown binding errors, which surface as exceptions, and return a generic 502 with a correlation id. **Never** echo `error.message` (the Phase 2A spike did; production must not).

**`waitUntil`:**
- Works through `this.ctx` of the entrypoint and through `cloudflare:workers` `waitUntil` (Phase 3A verified).
- Frontend proxies need no `waitUntil` of their own.

**Cancellation:** add `enable_request_signal` to the API Worker's compatibility flags if handlers should observe client aborts. Phase 2A showed it is otherwise invisible. This is optional: no current handler relies on cancellation.

**WebSocket `/api/updates`:**
- The proxy forwards the upgrade unchanged.
- The API keeps `Origin === request.url origin`. This holds because the original portal URL is preserved (Phase 2A).
- Sessions must carry the portal's audience.
- **Unverified on the edge:** delivery of alarm-initiated closes (Phase 2A local finding). The 55 s client renewal makes this non-blocking.

**URLs and origins to make portal-aware.** Each item is verified at the line given:
- **Email links** (`APP_BASE_URL`: password reset, account recovery, activation via `teacher-access-email.ts` L56–59, notifications): add `TEACHER_PORTAL_BASE_URL` and `ADMIN_PORTAL_BASE_URL`, chosen by account role.
- **`reset_teacher_password` URL** (`request.url` origin, L1011): use `TEACHER_PORTAL_BASE_URL`.
- **QR URLs** (`start_session` L2224, `qr-download` L50, `request.url` origin): use a stable `PUBLIC_QR_BASE_URL` (the Teacher portal). Keep the legacy hostname's `/qr` and `/api/qr` working until existing tokens expire.
- **Google OAuth:**
  - `GOOGLE_CALENDAR_REDIRECT_URI` is currently the legacy `workers.dev` callback (verified in `wrangler.staging.jsonc`).
  - The new value must be `<TEACHER_PORTAL_BASE_URL>/api/google-calendar/callback`, registered in Google **before** Teacher-portal QA.
  - Keep the legacy URI registered during the transition.
  - `settingsRedirect` uses the request origin, which then correctly lands on the Teacher portal.
- **Zoom QA diagnostic origin** (`zoom-import` L114, hard-coded legacy origin): leave it; it fails closed (404) elsewhere. If QA is needed on new hosts, change it only under its existing flag and expiry rules.
- **Main Admin recovery:** `recover-admin` is token-based and hard-codes the username. The link host must be the Admin portal.

**Images:**
- Each Frontend owns `/_vinext/image` with its own `ASSETS` and `IMAGES`. The API Worker drops both.
- **Unverified:** `IMAGES` transform behaviour (Phase 2A used pass-through only).

**Toolchain:**
- `@cloudflare/vite-plugin` 1.37.1 bundles wrangler 4.92.0 and writes `legacy_env` into its generated config; the top-level wrangler 4.144.0 rejects that.
- Decision for Phase 3B-1: deploy each Worker from a **hand-written** `wrangler.<worker>.staging.jsonc` pointing at its `dist` (the existing `wrangler.staging.jsonc` pattern), not from the generated config. Alternatively, align the plugin and wrangler versions in a separate dependency PR.

**Secrets:**
- Only the API Worker gets `GOOGLE_CLIENT_SECRET`, `ZOOM_*` (both accounts), `RESEND_API_KEY`, `MAIN_ADMIN_RECOVERY_TOKEN` and `MAIN_ADMIN_INITIAL_PASSWORD`.
- **Unverified:** that `RESEND_API_KEY`, `APP_BASE_URL`, `PASSWORD_RESET_FROM_EMAIL`, `NOTIFICATION_FROM_EMAIL` and `MAIN_ADMIN_*` are set on the current Staging Worker. They are not declared in `wrangler.staging.jsonc`.

**Zoom accounts 1 and 2:** unchanged and owned by the API Worker. Provider identity is `provider_account_key + meeting id` (verified in `zoom-import` and `zoom-schedule` queries). No re-creation or duplication during extraction.

---

## 11. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | Audience enforcement locks out legacy sessions or users | M | H | `LEGACY` default; enforcement only on API entrypoints; transition flag; legacy Worker unchanged |
| R2 | Teacher View semantics change by accident | M | H | Freeze §6 as a regression suite before 3B-1; no `actorRole` edits |
| R3 | Duplicate Cron work (reminders, backups) | M | H | §9 disable-first order; verification queries |
| R4 | Durable Object transfer loses or duplicates namespace | L | M (clients reconcile on epoch change) | DO-1 cross-script binding first; DO-2 only after rehearsal |
| R5 | Emails, QR or OAuth links point at the wrong host | H if unaddressed | H | §10 portal base URLs; stable QR base; keep legacy QR and callback |
| R6 | Raw errors leak through the proxy | M | M | Generic 502 + correlation id |
| R7 | Toolchain config mismatch at deploy | H | M | Hand-written deploy configs; exact-SHA CI per Worker |
| R8 | D1 path silently relied upon | L | M | Declare PostgreSQL-only; keep SQLite for unit tests |
| R9 | Route left out of the API build | M | H | Contract test: the API app re-exports exactly the 28 handlers and methods |
| R10 | Cross-script Durable Object binding behaves differently on the edge | M | M | Isolated Staging rehearsal; rollback = unbind |
| R11 | Main Admin bootstrap or recovery assumptions (hard-coded `HO SHAOLONG`) | L | M | Unchanged; documented; Admin portal hosts the flow |
| R12 | Product decisions A–D in §3 left open | M | M | User decision before the Teacher-portal permission matrix is finalized |

---

## 12. Acceptance criteria (for the full extraction, not this document)

1. The API-only build re-exports all 28 handlers with identical methods; a contract test fails if any handler or method is missing or extra.
2. For each route in §2 and each action in §3: identical status and body for MA, T, TV, signed-out, through the legacy Worker and through the API Worker (golden comparison against local PostgreSQL fixtures, extending Phase 3A).
3. Audience: a Teacher portal session works only on `TeacherPortalApi`, an Admin session only on `AdminPortalApi`. `LEGACY` sessions work on the legacy Worker always, and on the API only with the transition flag.
4. Teacher View on the Admin portal: the §6 allow/deny lists hold exactly; Google OAuth routes stay 403 in TV.
5. Live updates: a mutation in either portal invalidates the other portal's views without a reload. One Cron owner is verified.
6. Links: activation and reset → Teacher portal; Admin recovery → Admin portal; QR → stable public base; Google callback → Teacher portal; old QR links still resolve.
7. No provider duplication: the Zoom meeting count is unchanged across the cut-over; Google events are not duplicated.
8. CI: exact-SHA validation per Worker. Staging QA is evidence-based per `AGENTS.md`, with the legacy rollback demonstrated.

---

## 13. Implementation sequence (each stage needs approval; each lists what blocks it)

| Stage | Scope | Blocked by |
| --- | --- | --- |
| **3B-1 API app** | `apps/api`: re-export all 28 handlers; unchanged middleware; named entrypoints; contract test (R9); golden local PostgreSQL tests for §2/§3 (MA/T/TV/signed-out). No deploy | Review of this contract; decisions A–D are not needed yet (behaviour preserved) |
| **3B-2 Audience** | §5.1 migration files (reviewed, not executed), `getUser` audience gate (API entrypoints only), login per portal, logout cookie cleanup, tests | 3B-1; migration approval; the transition-flag decision |
| **3B-3 Portal URLs** | `TEACHER_/ADMIN_PORTAL_BASE_URL`, `PUBLIC_QR_BASE_URL`; email/QR/reset links; tests. Legacy defaults keep current behaviour | 3B-1; the actual hostnames chosen (domain still unverified) |
| **3B-4 Frontend shells** | Teacher and Admin portal Workers serving the existing UI modules (Phase 1 boundaries), `/api` proxy, image endpoint | 3B-1; UI migration plan (Phases 4/5 of the Notion plan) |
| **3B-5 Isolated Staging** | Deploy `brightpath-api-staging` (Cron `[]`, DO-1 cross-script binding), the two portals on new `workers.dev` hosts; the legacy Worker stays primary | 3B-1…4; hand-written deploy configs; secrets placed by the operator; the new Google callback registered |
| **3B-6 Cron handover** | §9 | 3B-5 QA PASS for API routes |
| **3B-7 Staging QA** | Full two-portal QA (auth, TV, attendance, QR, Zoom, Calendar, email, WebSocket, Cron, backups, rollback) | 3B-6 |
| **3B-8 DO transfer (optional)** | §8 DO-2 | Legacy retirement decision |
| **Production** | Separate approval; DNS cut-over | Everything above |

---

## 14. Rollback plan

- **Code:** each stage is a separate PR; revert per PR. The legacy monolith is never modified by 3B-1/3B-4 (it is the rollback target).
- **Traffic:** portal hostnames are new. Rolling back means pointing users back at the legacy hostname, which keeps working throughout. Its QR and OAuth URLs stay registered.
- **Database:** the §5.1 column is additive with a default. Roll back by redeploying code that ignores it; dropping the column is not required and must not be done under pressure.
- **Cron:** reverse §9 order.
- **Durable Object:** DO-1 = unbind; DO-2 = reverse transfer, rehearsed first.
- **Secrets/OAuth:** keep legacy secrets and callback until the user approves retirement.

---

## 15. Verified findings vs. unresolved assumptions

**Verified (source at `2ca4705`):**
- All 28 routes: methods, guards, Teacher View behaviour, side effects (§2).
- All 50 `/api/app` actions, traced through helpers (§3).
- No `actorRole` use in `/api/app`.
- Role-neutral shared Student mutations, intended (by test).
- Teacher-team Class remove/restore/permanent-delete.
- `GET /api/app` and login write side effects.
- Request-origin-derived QR and reset URLs.
- Single `APP_BASE_URL` for emails.
- Legacy Google callback and hard-coded Zoom QA origin.
- PostgreSQL-only SQL in reset/recovery routes.
- Durable Object storage content and client epoch reconcile.
- Cron schedule and tasks.
- Binding inventory in `wrangler.staging.jsonc`.

**Inferred:**
- Cron tasks are idempotent across a one-minute gap (from due-time queries).
- `LEGACY` default keeps legacy inserts valid (column omitted in the `INSERT`).

**Unverified / open:**
- Cloudflare edge behaviour of cross-script Durable Object bindings, class transfer, alarm-close delivery and the `IMAGES` transform.
- Deployed secrets not declared in config.
- Actual owned domain.
- Product decisions A–D (§3).
- Whether D1 remains a supported runtime.
- Cloudflare documentation pages (not reachable from this session).
