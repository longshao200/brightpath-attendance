# Phase 3A — Real Backend API Build Proof

**Status:** local feasibility evidence only. Nothing was deployed or migrated. No real Staging/Production database, Hyperdrive, Supabase, Zoom, Google or email resource was used.

## 1. Baseline, branch and sources

| Item | Value |
| --- | --- |
| Baseline `origin/main` | `4b176d3f2523f47e16ad68878d168970e89ccb90` (PR #313 merge). Verified before branching |
| Branch | `feature/real-api-build-proof` |
| Commit | See the Draft PR; the head SHA is recorded there |
| Toolchain | Node 24.22.1, vinext 0.0.50, Vite 8.0.13, `@cloudflare/vite-plugin` 1.37.1, Miniflare 4.20260515.0 (workerd), PostgreSQL 16 (local throwaway cluster), React 19.2.6 |

**Read before coding:**
- `AGENTS.md`, `docs/qa/change-impact-map.md`
- `docs/architecture/portal-split-spike-report.md`, `spikes/portal-split/README.md`
- Notion *Teacher & Admin Portal Split — Phase 2 Architecture Specification*, including the *Phase 2B Real Portal Architecture & API Separation Contract* section. This was read live through the Notion connector, edited 2026-11-11 14:08 UTC.

Impact map families: AUTH, TCH (Teacher View), CLS, ZM, CAL, RF (live updates), INF. No QA case is claimed as executed. This is source/runtime evidence on a local build, not Staging QA.

## 2. Files changed

**Created (test-only)**
- `spikes/real-api/`:
  - `.gitignore`, `tsconfig.json`, `vite.config.ts`, `wrangler.jsonc`
  - `app/api/{auth/me, app, zoom-schedule, google-calendar}/route.ts`: one-line re-exports of the real handlers
  - `app/api/proof/context/route.ts`: test probe
  - `worker/entry.ts`, `worker/portal-context.ts`, `worker/cloudflare-entrypoint.d.ts`
  - `tests/harness.mjs`, `tests/real-api.test.mjs`
  - `scripts/run-proof.mjs`, `scripts/action-inventory.mjs`
  - `evidence/local-run.json`
- `tests/real-api-proof-contract.test.mjs`: 5 static contract tests in the main suite.
- `docs/architecture/real-api-build-proof.md`: this report.

**Modified**
- `package.json`: adds the `proof:real-api` script.
- `scripts/ci/test-shards.json`, `scripts/ci/test-expectations.json`, `scripts/ci/README.md`: CI inventory regenerated for the new test file.

**Not modified:** every `app/**` file, `lib/**`, `worker/index.ts`, `vite.config.ts`, `db/**`, `drizzle*/**`, `wrangler.staging.jsonc`, `wrangler.test.jsonc`, workflows, secrets.

## 3. How the proof is built

```
portal Worker (Teacher) ──services[].entrypoint="TeacherPortalApi"──┐
portal Worker (Admin)   ──services[].entrypoint="AdminPortalApi"────┤
                                                                    ▼
spikes/real-api/worker/entry.ts
  - removes client x-brightpath-portal|audience|actor|role* headers
  - AsyncLocalStorage portal = TEACHER | ADMIN (from the entrypoint class)
  - calls the UNCHANGED worker/index.ts default export (real middleware)
        └─ vinext app router built from spikes/real-api/app, which contains ONLY
           re-exports of the real app/api handlers (`export { GET } from "@/app/api/…/route"`)
```

- **Build:** `vinext build` run inside `spikes/real-api`, with a Vite alias `@/` → repository root so the real handlers resolve their real `@/lib/**` imports.
- **Run:** the built `dist/server/index.js` executes in Miniflare/workerd. Two minimal portal Workers bind to the API Worker's named entrypoints.
- **Isolation:** every outbound `fetch` from the API Worker goes to a blocking `outboundService` that records it.
- **Databases:** either a local Miniflare D1 seeded from the repository's `drizzle/*.sql`, or a throwaway local PostgreSQL 16 cluster on `127.0.0.1:55432`, seeded from `drizzle-postgres/*.sql` and reached through a **local** Hyperdrive binding.
- **Fixtures:** dummy only, in an `example.invalid` / `proof-*` namespace.
- **Not run:** no migration tooling, no `wrangler deploy` or `wrangler dev`, no `--remote`.

Run: `npm run proof:real-api`.

## 4. Independent API build evidence

| Check | Result | Evidence |
| --- | --- | --- |
| API-only vinext build | **PASS** | Exit 0 in about 4 s. Routes: `λ /api/app`, `λ /api/auth/me`, `λ /api/google-calendar`, `λ /api/zoom-schedule`, plus the test probe `λ /api/proof/context`. No layout, no pages |
| Real handler code in the bundle | **PASS** | `dist/server/index.js` (1.45 MB) contains the real handler strings, e.g. `"Zoom Schedule access denied."` and `"The Teacher must connect their own Google account while signed in."` |
| No original frontend required | **PASS** | No UI component appears in either bundle: `TeacherWeeklyBoard`, `ApplicationSidebar` and `Recovery Center` have 0 matches. vinext still emits a 300 KB client runtime (4 framework files, versus 25 asset files in the full app); the API Worker never serves it |
| Generated Worker config is binding-free | **PASS** | `dist/server/wrangler.json`: `workers_dev: false`, no D1, Hyperdrive or Durable Object. Bindings come only from the local harness |
| Type-check of proof sources | **PASS** | `tsc -p spikes/real-api/tsconfig.json`: 0 errors in `spikes/`. The 21 errors reported are pre-existing ones in the real modules it includes; the root total stays at 41 |

`_`-prefixed folders are private in vinext, as in Next.js. A probe placed at `app/api/__proof` was silently not routed until renamed.

## 5. Real route execution evidence

Full evidence: `spikes/real-api/evidence/local-run.json`. `npm run proof:real-api` gives **22 tests: 20 PASS, 2 FAIL**.

| Check | PostgreSQL via local Hyperdrive | D1 (SQLite) |
| --- | --- | --- |
| `GET /api/auth/me`: signed-out 401 `{user:null}`; Main Admin; Teacher; Teacher View; forged Teacher View cookie; expired session; disabled account | **PASS** | **PASS** |
| `GET /api/app`: 401; Main Admin sees both Classes; Teacher and Teacher View see only the assigned Class; `Cache-Control: private, no-store, max-age=0` | **PASS** | **FAIL**: `no such column: t.last_login_at` / `c.calendar_sync_enabled` (see §7.2) |
| `POST /api/app` `class_roster` + `search_students` (read-only): `ensureClassAccess` 200/403/401, Teacher View scoped | **PASS** | **PASS** |
| `GET /api/zoom-schedule`: 401; Main Admin `canApprove:true`; Teacher with the flag 200; Teacher without it 403; Teacher View uses the *viewed* Teacher's flag | **PASS** | **FAIL**: `no such column: c.calendar_sync_enabled` (see §7.2) |
| `GET /api/google-calendar`: real Teacher 200 (connected / not connected); Main Admin 403; Teacher View 403; no Google call | **PASS** | **PASS** |
| Real `worker/index.ts` middleware: `/api/updates` returns 400 without an upgrade, 403 for a cross-Origin request, and 503 "Live update binding is not configured." (no Durable Object bound) | **PASS** | **PASS** |
| Named entrypoints: portal identity from the binding; spoofed headers stripped; `x-brightpath-mutation-id` preserved; default export 404 | **PASS** | **PASS** |
| `cloudflare:workers` `waitUntil` from a route handler completes after the response, with the entrypoint context (`done:TEACHER`) | **PASS** | **PASS** |
| Current baseline: either entrypoint accepts any valid session (no audience field yet) | **PASS** (characterization of current behaviour) | **PASS** |
| Error semantics: unknown action 400 `{"error":"Unknown action."}`; malformed JSON 400 (parser message); missing Class 400 `{"error":"Class is required."}`; unexported method 405 (empty body); unknown route 404 `text/plain "Not Found"` | **PASS** | **PASS** |
| No external network request left the API Worker | **PASS** (0 requests) | **PASS** (0 requests) |

## 6. Authentication and permission matrix (selected routes, current source behaviour; no change made)

"Teacher View" means Main Admin with a valid `brightpath_teacher_view` cookie: `actorRole=MAIN_ADMIN`, effective `role=TEACHER`, `viewingAsTeacher` set.

| Route | Method | Authentication | Main Admin | Teacher | Teacher View | Database dependencies | External providers | Env bindings |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `/api/auth/me` | GET | Optional: no session gives 401 `{user:null}` | 200, `role=actorRole=MAIN_ADMIN` | 200, own `teacherId` | 200, `role=TEACHER`, `actorRole=MAIN_ADMIN`, `viewingAsTeacher`, viewed Teacher's Zoom flag. A forged signature falls back to plain Main Admin | `auth_sessions`, `accounts`, `teachers` | none | `DB` or `HYPERDRIVE` + `BRIGHTPATH_DATABASE` |
| `/api/app` | GET | `requireUser` | 200, all data | 200, Class-team scoped. **Also writes:** activates a `PENDING_ACTIVATION` Teacher and re-links orphaned Classes before reading | 200, scoped to the viewed Teacher. **The same writes run**, because the branch checks the effective `role=TEACHER` | Most business tables (18 response collections) | none on GET (0 outbound) | `DB`/`HYPERDRIVE`, `BRIGHTPATH_DATABASE` |
| `/api/app` | POST | `requireUser` plus per-action checks (50 actions, §6.1) | per action | per action | **No `actorRole` / `viewingAsTeacher` check anywhere in `/api/app`.** Teacher View is treated as that Teacher for all 50 actions | per action | Zoom, Google Calendar, email and recovery snapshot on specific actions | `DB`/`HYPERDRIVE`, provider secrets, `waitUntil` |
| `/api/zoom-schedule` | GET | `requireUser` + `authorize()` | 200, `canApprove:true` | 200 only with `zoom_scheduling_enabled=1`, else 403 | Uses the viewed Teacher's flag; `canApprove:false` | `classes`, `class_teachers`, `lesson_instances`, Zoom booking/mapping tables | none on GET (0 outbound); the lifecycle flag is read from env | `DB`/`HYPERDRIVE`, Zoom env flags |
| `/api/google-calendar` | GET | `requireCalendarTeacher` (actual actor) | 403 | 200 (connection status only) | **403**: only a real Teacher actor may manage Google Calendar | `teacher_calendar_connections` | none on GET | `DB`/`HYPERDRIVE` |

### 6.1 `/api/app` POST action inventory (static, generated)

Generated by `node spikes/real-api/scripts/action-inventory.mjs` from the current source. It lists only what is **visible inside each action's own branch**. Helpers can apply further checks or writes, so this is a review aid for the route/action permission matrix, not an authorization proof. "Live-update scopes" come from `lib/teacher-update-scopes.mjs`.

**Before the portal-audience matrix is approved, these need explicit route-level decisions:**
- **Teacher View performs Teacher-scoped writes.** `/api/app` has no `actorRole` check, so a Main Admin in Teacher View can do every Teacher action as that Teacher. That includes attendance, lesson notes, sessions and cancellations, and the GET bootstrap writes.
- **Mixed-role actions:** `add_class`, `edit_class`, `cancel_lesson`, `restore_lesson`, `start_session` and `close_session` have both Teacher and Main Admin branches.
- **Helper-scoped access only (verify inside the helper):** `bulk_students`, `student_bulk_status`, `bulk_permanent_remove_students`, `student_removal_status`, `student_removal_supersession_status`, `refresh_shared_sessions`, `session_roster`, `deactivate_qr` and `set_attendance`.
- **Main Admin-only (Admin portal only):** the Teacher-management actions `add_teacher`, `copy_activation_link`, `resend_activation_email`, `reset_teacher_password`, `edit_teacher`, `restore_teacher`, `delete_teacher`, `remove_teacher`, `preview_permanent_delete_teacher` and `permanent_delete_teacher`.
- **Provider side effects** (Zoom / Google / email): the Class and lesson lifecycle actions and the Teacher access emails.

| Action | Access checks visible in the branch | Direct write visible in branch | Provider / side-system referenced | `waitUntil` | Live-update scopes |
| --- | --- | --- | --- | --- | --- |
| `add_student` | ensureClassAccess, Teacher-specific branch, user passed to helper (helper-scoped) | yes | — | — | app, attendance |
| `archive_student` | ensureStudentAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance |
| `bulk_students` | user passed to helper (helper-scoped) | yes | — | yes | app, attendance |
| `student_bulk_status` | user passed to helper (helper-scoped) | yes | — | yes | — |
| `bulk_permanent_remove_students` | user passed to helper (helper-scoped) | yes | — | yes | app, attendance |
| `student_removal_supersession_status` | user passed to helper (helper-scoped) | none visible (helpers may write) | — | — | — |
| `student_removal_status` | user passed to helper (helper-scoped) | none visible (helpers may write) | — | yes | — |
| `permanent_delete_student` | ensureStudentAccess, user passed to helper (helper-scoped) | yes | Recovery snapshot | — | app, attendance |
| `edit_student` | ensureStudentAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance |
| `add_teacher` | MAIN_ADMIN only | yes | Email | — | — |
| `copy_activation_link` | MAIN_ADMIN only | yes | Email | — | — |
| `resend_activation_email` | MAIN_ADMIN only | none visible (helpers may write) | Email | — | — |
| `reset_teacher_password` | MAIN_ADMIN only | yes | — | — | — |
| `edit_teacher` | MAIN_ADMIN only | yes | Zoom, Email | — | app, zoom |
| `restore_teacher` | MAIN_ADMIN only | yes | — | — | — |
| `delete_teacher` | MAIN_ADMIN only | yes | — | — | — |
| `remove_teacher` | MAIN_ADMIN only | yes | — | — | — |
| `preview_permanent_delete_teacher` | MAIN_ADMIN only | none visible (helpers may write) | — | — | — |
| `permanent_delete_teacher` | MAIN_ADMIN only | yes | — | — | — |
| `add_class` | ensureClassAccess, Teacher-specific branch, Main Admin-specific branch, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | — | app, attendance, zoom |
| `edit_class` | ensureClassAccess, Teacher-specific branch, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | — | app, attendance, zoom |
| `sync_saved_class_zoom` | ensureClassAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | Zoom | — | app, attendance, zoom |
| `retry_zoom_class_setup` | ensureClassAccess, Main Admin-specific branch, user passed to helper (helper-scoped) | none visible (helpers may write) | Zoom | — | — |
| `reconcile_zoom_class_provider` | ensureClassAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | Zoom | — | — |
| `void_empty_class_sessions` | ensureClassLifecycleAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance, zoom |
| `class_lifecycle_status` | inline SQL Main Admin / class-team filter | none visible (helpers may write) | Google Calendar | — | — |
| `remove_class` | ensureClassLifecycleAccess, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | — | app, attendance, zoom |
| `restore_class` | ensureClassLifecycleAccess, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | — | app, attendance, zoom |
| `set_lesson_calendar_sync` | ensureClassAccess, ensureLessonAttendanceAccess, user passed to helper (helper-scoped) | yes | Google Calendar | yes | — |
| `retry_calendar_sync` | ensureClassAccess, ensureLessonAttendanceAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | Google Calendar | — | — |
| `permanent_delete_class` | ensureClassLifecycleAccess, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar, Recovery snapshot | — | app, attendance, zoom |
| `enrol_student` | ensureClassAccess, inline SQL Main Admin / class-team filter, user passed to helper (helper-scoped) | yes | — | — | app, attendance, zoom |
| `remove_enrolment` | ensureClassAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance, zoom |
| `class_roster` | ensureClassAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | — | — | — |
| `search_students` | ensureClassAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | — | — | — |
| `schedule_lesson` | ensureClassAccess, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | yes | app, attendance, zoom |
| `edit_scheduled_lesson` | ensureClassAccess, ensureLessonAttendanceAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | Zoom, Google Calendar | yes | app, attendance, zoom |
| `ensure_regular_occurrence` | ensureClassAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance, zoom |
| `lesson_cancellation_state` | ensureClassAccess, user passed to helper (helper-scoped) | none visible (helpers may write) | Zoom | — | — |
| `cancel_lesson` | ensureClassAccess, ensureLessonAttendanceAccess, Teacher-specific branch, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | yes | app, attendance, zoom |
| `restore_lesson` | ensureClassAccess, ensureLessonAttendanceAccess, Teacher-specific branch, user passed to helper (helper-scoped) | yes | Zoom, Google Calendar | yes | app, attendance, zoom |
| `start_session` | ensureClassAccess, ensureLessonAttendanceAccess, Teacher-specific branch, inline SQL Main Admin / class-team filter, user passed to helper (helper-scoped) | yes | Google Calendar | — | app, attendance, zoom |
| `edit_session` | ensureClassAccess, user passed to helper (helper-scoped) | yes | Google Calendar | — | app, attendance, zoom |
| `refresh_shared_sessions` | user passed to helper (helper-scoped) | none visible (helpers may write) | — | — | — |
| `session_roster` | user passed to helper (helper-scoped) | none visible (helpers may write) | — | — | — |
| `deactivate_qr` | user passed to helper (helper-scoped) | yes | — | — | app, attendance |
| `set_attendance` | inline SQL Main Admin / class-team filter, user passed to helper (helper-scoped) | yes | — | — | attendance |
| `save_lesson_note` | inline SQL Main Admin / class-team filter | yes | — | — | attendance |
| `edit_closed_attendance` | ensureClassLifecycleAccess, user passed to helper (helper-scoped) | yes | — | — | app, attendance, zoom |
| `close_session` | ensureClassAccess, ensureLessonAttendanceAccess, Teacher-specific branch, user passed to helper (helper-scoped) | yes | — | — | attendance, zoom |

## 7. Database and runtime findings

1. **The PostgreSQL adapter runs unchanged in the API-only build.** `PostgresD1Database` (`pg` over workerd sockets with `nodejs_compat`) connected through a local Hyperdrive binding. Every route passed against the real `drizzle-postgres` schema; the only local fixture prerequisites were the Supabase roles `anon` and `authenticated`.
2. **Pre-existing SQLite/D1 schema drift.** This is not caused by the split.
   - `db/schema.ts` and `drizzle-postgres/0006` and `/0019` define `teachers.last_login_at` and `classes.calendar_sync_enabled`, which the real handlers query.
   - The SQLite migrations in `drizzle/` never add `last_login_at`, and do not add `calendar_sync_enabled` to `classes`.
   - So `GET /api/app` and `GET /api/zoom-schedule` return 500 on D1.
   - Staging uses PostgreSQL (`BRIGHTPATH_DATABASE: "postgres"`). Whether the D1 path is still supported needs an owner decision; any fix belongs in a separate change.
3. **The real middleware works without the frontend bundle.** `/api/updates` guards, update-recipient capture and post-commit publication all live in `worker/index.ts` around vinext's router, and run as-is. Capture and publication are skipped when `TEACHER_UPDATES` is unbound. This proof deliberately binds no Durable Object, so publication depends on the separately planned TeacherUpdates transfer.
4. **`waitUntil` and context.** `waitUntil` from `cloudflare:workers` and `ctx.waitUntil` both reach the entrypoint's execution context. `AsyncLocalStorage` portal context survives into `waitUntil` work, and the existing `withDatabaseUpdates` commit observer uses the same mechanism.
5. **The test-environment database guard** (`ENVIRONMENT === "test"` signed SQL path) was not exercised. It needs the guarded test database identity and signing key, and none were used.
6. **`GET /api/app` is not side-effect-free** (§6). Proxies must not cache or retry it as if it were safe; current responses already send `private, no-store`.
7. **Error semantics are the real handlers' own.** Two framework-level responses come from vinext: 405 with an empty body for unexported methods, and 404 `text/plain` for unknown routes. Malformed JSON exposes the parser message, which is existing behaviour.
8. **Harness note:** Miniflare's `getWorker()` tunnels requests through its internal `/cdn-cgi` path, whose validation rejects foreign `Origin` headers with a plain-text 403 "Invalid Origin header". The harness therefore uses hostname routes with `dispatchFetch`. This is a test-tool artifact, not a BrightPath or Service Binding behaviour.
9. **Client identity headers:** the Phase 2A proxy stripped every `x-brightpath-*` header, which would also drop the real `x-brightpath-mutation-id` that `worker/index.ts` uses for update publication. The entrypoint here strips only identity headers (`portal|audience|actor|role`).

## 8. Named entrypoint results (questions F and G)

- Portal Workers bound with `serviceBindings: { API: { name: "api", entrypoint: "TeacherPortalApi" | "AdminPortalApi" } }` reach the real handlers. Requests keep the browser-facing URL (`https://teacher.proof.invalid/...`), Origin and cookies.
- Inside a route handler, the portal (`TEACHER` / `ADMIN`) comes from the entrypoint class through `AsyncLocalStorage`. A client `x-brightpath-portal: ADMIN` sent to the Teacher binding is stripped and has no effect. The API's default export returns 404, so there is no public route.
- **Not enforced yet, by design:** sessions carry no audience, so a Teacher session currently works through `AdminPortalApi` and vice versa. That is recorded as current behaviour, not a pass for audience enforcement. Enforcing it needs the proposed additive `auth_sessions.portal_audience` (`LEGACY` / `TEACHER` / `ADMIN`) and a reviewed migration. Neither is authorized or done here.

## 9. Answers to the critical questions

| # | Question | Result |
| --- | --- | --- |
| A | Can vinext build an API-only app containing real route handlers? | **PASS** |
| B | Can the Worker invoke the actual route handlers without the original frontend? | **PASS** |
| C | Do the existing database adapter and Cloudflare runtime imports work in this API-only build? | **PASS** on PostgreSQL / local Hyperdrive. **FAIL** for 2 of 5 routes on D1, because of the pre-existing SQLite schema drift (§7.2) |
| D | Can the real authentication helpers operate with isolated fixtures? | **PASS**: `getUser`, `requireUser`, `requireCalendarTeacher`, Teacher View signature, expiry, disabled account |
| E | Can the API Worker keep the existing request middleware without the frontend bundle? | **PASS**: unchanged `worker/index.ts`. Live-update publication additionally needs the TeacherUpdates Durable Object, which was not moved here |
| F | Can the API be called through the named `TeacherPortalApi` and `AdminPortalApi` entrypoints? | **PASS** |
| G | Can portal identity be derived from the trusted entrypoint rather than a browser header? | **PASS** for derivation. Enforcement against sessions is **BLOCKED** pending the approved `portal_audience` design and migration |

## 10. Remaining blockers

1. `auth_sessions.portal_audience` design and migration (PostgreSQL + SQLite paths) need separate review and approval before any portal audience can be enforced.
2. The route + action permission matrix (all 28 routes and the 50 `/api/app` actions) needs owner decisions. Above all: what Teacher View may write, and which actions belong to which portal.
3. TeacherUpdates Durable Object transfer and single Cron owner: separate runbook. Live-update publication from an API Worker depends on it.
4. SQLite/D1 schema drift (§7.2): decide whether D1 is still supported; fix separately if so.
5. Deploy path: the Phase 2A toolchain finding still applies (plugin-generated `legacy_env` versus top-level wrangler 4.144.0). This proof ran the build output directly in Miniflare and did not resolve it.
6. Real Cloudflare edge, Hyperdrive and Staging behaviour is unverified; this is local only.

## 11. Recommended next implementation step

**Phase 3B (needs approval):** document and approve the full 28-route plus 50-action permission and portal-audience matrix, using §6 and the generated inventory as the starting point. In parallel, write the `portal_audience` migration design (no execution) and the TeacherUpdates transfer and Cron-owner runbook.

Only after that, extract the remaining routes incrementally into a real API app (`apps/api`) using this proof's zero-duplication pattern:
- one-line re-exports of the existing `app/api/**` handlers
- the unchanged `worker/index.ts` middleware
- named portal entrypoints

Keep the monolithic Worker as the deployed system and rollback until Staging QA passes.
