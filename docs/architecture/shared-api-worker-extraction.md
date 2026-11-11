# Phase 3B-1A — Independent Shared API Worker

**Status:** the independent API application builds and runs locally with all 28 real route handlers. Nothing was deployed, migrated or connected to a real database, provider or Cloudflare resource. The legacy monolith is unchanged and remains the only deployed system.

| Item | Value |
| --- | --- |
| Base `origin/main` | `f13a6cd2b5edcbbe92efe26d0c4d630b2a7dce59` (PR #315 merge), verified before branching. The only change since `2ca4705` is the contract document |
| Branch | `feature/shared-api-worker-extraction` |
| Contract | `docs/architecture/backend-extraction-contract.md` (§1 decisions 1, 2, 5, 6; §2 route matrix; §3 action matrix; §10 forwarding) |
| Toolchain | Node 24.22.1, vinext 0.0.50, Vite 8.0.13, `@cloudflare/vite-plugin` 1.37.1, Miniflare 4.20260515.0 (workerd), PostgreSQL 16 (local throwaway cluster) |

---

## 1. Architecture and application structure

```
apps/api/
  app/api/**/route.ts      28 one-line re-exports of the REAL handlers (route registry)
  worker/entry.ts          TeacherPortalApi / AdminPortalApi → unchanged worker/index.ts
  worker/portal-context.ts trusted portal identity (AsyncLocalStorage) + identity-header stripping
  worker/cloudflare-entrypoint.d.ts   types: WorkerEntrypoint for the repo's module shim
  portal-binding.mjs (+.d.mts)        portal-side forwarding for future frontend Workers
  vite.config.ts           vinext + @cloudflare/vite-plugin; "@/" alias → repository root
  wrangler.jsonc           LOCAL build config: no routes, workers.dev, bindings, DO, Cron or secrets
  tsconfig.json            extends the root config
  tests/harness.mjs        local PostgreSQL + Miniflare topology
  tests/golden.test.mjs    legacy-vs-Shared-API golden comparison
  tests/runtime.test.mjs   entrypoints, WebSocket, publication, binding errors, scheduled()
  scripts/run-tests.mjs    builds both apps, then runs the two suites one at a time
  evidence/golden-local-run.json      normalized evidence of the last local run
scripts/build-shared-api.mjs           `npm run build:shared-api`
tests/shared-api-worker-contract.test.mjs   main-suite contract test (CI)
```

- **Build:** `npm run build:shared-api` (`vinext build` in `apps/api`) writes `apps/api/dist/{server,client}`, independent of the root `dist/`.
- **Run locally:** `npm run test:shared-api` builds the unchanged legacy app and the Shared API, then runs both suites.
- **No UI in the bundle:** `apps/api/app` contains no layout or page. vinext still emits its small client framework runtime, which the API Worker never serves.

---

## 2. Route registration — all 28 routes

`vinext build` in `apps/api` reports all 28 routes as `λ` (dynamic route handlers): every route of the contract's §2, and nothing else.

`tests/shared-api-worker-contract.test.mjs` (main suite, runs in CI) asserts:
- The legacy `app/api` still has exactly the 28 contract routes and methods.
- `apps/api/app/api` contains exactly 28 route files, each a **single** `export { … } from "@/app/api/<same path>/route"` re-export.
- Each re-export lists every handler and route-config export of its source file. This includes `dynamic = "force-dynamic"` on the three Google Calendar routes.
- The resulting registry equals the 38 route methods of the contract.

No handler logic is copied or simplified.

---

## 3. Worker entrypoint design

- **Named entrypoints:**
  - `TeacherPortalApi` and `AdminPortalApi` both call `handleForPortal(portal, request, this.env, this.ctx)`.
  - That function removes client identity headers matching `x-brightpath-(portal|audience|actor|role)(-…)` and keeps `x-brightpath-mutation-id` and every other header.
  - It runs the **unchanged** `worker/index.ts` default `fetch` inside an `AsyncLocalStorage` portal context.
  - Request URL, Origin, Cookie, method, query, body and the execution context (`waitUntil`) pass through unchanged. The upstream `Response`, including all `Set-Cookie` headers, is returned as is.
- **Generic errors:**
  - If anything escapes the production handler, the entry logs `{portal, correlationId, errorType}` and returns a generic 500 with `correlationId`. It never returns `error.message`.
  - On the portal side, `forwardToSharedApi` turns a failed binding invocation into a generic **502** with a correlation ID (and the `x-brightpath-correlation-id` header). The exception is logged, never returned.
- **No public surface:**
  - The default export's `fetch` returns 404 `{"error":"Not found."}`.
  - `wrangler.jsonc` declares no route and no `workers.dev`.
- **`scheduled()`:** the default export's `scheduled` is the production handler itself, kept for compatibility. **No Cron trigger is configured**, so Cron ownership stays with the legacy Worker.
- **Durable Object:** the entry does **not** export `TeacherUpdates`. The namespace stays owned by the legacy Worker. Locally the API binds to it across scripts (`scriptName`), as in the contract's DO-1 stage.
- **Local diagnostics:** with `SHARED_API_DIAGNOSTICS=1` (set only by the local harness, never in a deployable config), responses carry `x-shared-api-portal` and `x-shared-api-stripped`. The golden comparison ignores these headers.

---

## 4. Middleware reuse evidence

`apps/api/worker/entry.ts` imports `../../../worker/index` (the production module) **unchanged**. **No production file was modified:** `git diff` against the base touches nothing under `app/`, `lib/`, `worker/`, `components/`, `db/`, `drizzle*/` or the real Wrangler configs.

Verified locally through the API Worker:

| Behaviour of `worker/index.ts` | Evidence |
| --- | --- |
| `/api/updates`: 400 without an upgrade, 401 unauthenticated, 403 cross-Origin, 101 with session + same Origin | `runtime.test.mjs` WebSocket test |
| Mutation update-recipient capture → database commit observation → `ctx.waitUntil(publishCommittedUpdate)` → `TeacherUpdates.notify` | Main Admin `enrol_student` via the Admin portal: the Teacher's socket (Teacher portal) receives `changed` with scopes `app, attendance, zoom`; the admin's own socket receives the `x-brightpath-mutation-id` that was sent through the binding |
| Error handling, route semantics | 181/181 golden steps identical to the legacy Worker (§5) |
| `scheduled()` | Invoked on both Workers locally: `outcome: "ok"` |

---

## 5. Authentication and permission results

**Method:**
- Golden comparison of the **unchanged legacy build** (root `dist/`) against the **Shared API build** reached through its portal entrypoints. Admin-side identities go through `AdminPortalApi`; Teacher-side identities through `TeacherPortalApi`.
- Both run in workerd with local Hyperdrive bindings to two **identical** clones of one local PostgreSQL fixture database, built from `drizzle-postgres/*.sql` plus dummy fixtures.
- 181 ordered requests, including mutations, run against each side. Responses are compared on status, `Content-Type`, `Cache-Control`, `Location`, `Content-Disposition`, `Set-Cookie` and the body.
- Normalization covers only values that are random by design: UUIDs, 64-hex tokens, QR tokens/codes, timestamps, hostnames and `*_ms` timings. Binary bodies are compared by length and magic bytes.

**Result: 181/181 identical, 0 mismatches.** Both databases end with identical row counts in 11 business tables. Both Workers attempted the identical outbound requests, all blocked locally (only `POST https://oauth2.googleapis.com/revoke` from `google-calendar/disconnect`).

**Identities covered:**

| Identity | Steps |
| --- | --- |
| Main Admin | 34 |
| Real Teacher with Zoom access (Teacher One) | 48 |
| Real Teacher without Zoom, not on Class One (Teacher Two) | 39 |
| Main Admin in Teacher View of Teacher One / of Teacher Two | 28 / 4 |
| Forged Teacher View cookie | 1 |
| Signed out | 19 |
| Expired session | 2 |
| Disabled account | 2 |
| Logout sessions | 2 + 2 |

**Absolute checks, independent of equality** (contract §2, §3, §6). All of these PASS:
- Signed-out, expired and disabled → 401.
- Teacher View → `role=TEACHER`, `actorRole=MAIN_ADMIN`, `viewingAsTeacher`; a forged view cookie → plain Main Admin.
- The **10 Main Admin-only `/api/app` actions → 403 for the real Teacher and for Teacher View**.
- Class-team scoping: 403 for a non-member Teacher and for Teacher View of a non-member.
- Shared Student edit is allowed (role-neutral, by design).
- Zoom Schedule GET → 403 without the Zoom flag (including Teacher View of Teacher Two); `approve`/`reject` → 403 for Teacher and Teacher View.
- Google Calendar → 403 for Main Admin and Teacher View, 200 for the real Teacher.
- Recovery / System Recovery → 403 in Teacher View.
- Zoom hosts / import-ignore → 403 for Teachers; Teacher-type PDF → 403 for Teachers.
- Teacher View cannot be entered by a Teacher or while already viewing.
- Logout invalidates the session (401 afterwards).

Plus:
- The Teacher View cookie issued by the **real** `/api/auth/teacher-view` handler works end to end through the Admin portal, and Google Calendar stays 403 under it.
- Login `Set-Cookie` arrives unchanged through the binding (`brightpath_session=<64 hex>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600`).

### 5.1 Coverage per route and method — 38/38 exercised (generated from the evidence)

| Route | Method | Steps | Persona → status (legacy = Shared API) |
| --- | --- | --- | --- |
| `/api/app` | GET | 9 | signedOut 401, admin 200, teacherOne 200, teacherTwo 200, viewAsOne 200, viewAsTwo 200, expired 401, disabled 401, logoutTeacher 401 |
| `/api/auth/account-recovery` | POST | 1 | signedOut 503 |
| `/api/auth/activate` | POST | 2 | signedOut 400 |
| `/api/auth/forgot-password` | POST | 1 | signedOut 503 |
| `/api/auth/login` | POST | 4 | signedOut 400, signedOut 401, signedOut 200 |
| `/api/auth/logout` | POST | 2 | logoutAdmin 200, logoutTeacher 200 |
| `/api/auth/me` | GET | 10 | signedOut 401, admin 200, teacherOne 200, teacherTwo 200, viewAsOne 200, viewAsTwo 200, forgedView 200, expired 401, disabled 401, logoutAdmin 401 |
| `/api/auth/recover-admin` | POST | 2 | signedOut 400, signedOut 410 |
| `/api/auth/reset-password` | POST | 1 | signedOut 500 |
| `/api/auth/reset-teacher` | POST | 1 | signedOut 400 |
| `/api/auth/teacher-view` | DELETE | 2 | viewAsOne 200, teacherOne 403 |
| `/api/auth/teacher-view` | POST | 4 | admin 200, admin 404, teacherOne 403, viewAsOne 403 |
| `/api/google-calendar/callback` | GET | 1 | teacherOne 303 |
| `/api/google-calendar/connect` | GET | 3 | teacherOne 503, admin 503, viewAsOne 503 |
| `/api/google-calendar/disconnect` | POST | 2 | viewAsOne 403, teacherOne 200 |
| `/api/google-calendar` | GET | 5 | signedOut 401, admin 403, teacherOne 200, teacherTwo 200, viewAsOne 403 |
| `/api/google-calendar` | PATCH | 3 | admin 500, teacherTwo 409, teacherOne 200 |
| `/api/internal/zoom-connectivity` | POST | 1 | admin 404 |
| `/api/qr-download` | GET | 2 | teacherOne 200, teacherTwo 403 |
| `/api/qr-download` | POST | 1 | teacherOne 400 |
| `/api/qr-settings` | GET | 3 | admin 403, teacherOne 200, viewAsOne 200 |
| `/api/qr-settings` | POST | 2 | teacherOne 400, teacherOne 200 |
| `/api/qr` | GET | 1 | signedOut 404 |
| `/api/qr` | POST | 1 | signedOut 400 |
| `/api/recovery` | GET | 3 | admin 200, teacherOne 403, viewAsOne 403 |
| `/api/recovery` | POST | 1 | admin 400 |
| `/api/reports/excel` | GET | 3 | admin 200, teacherOne 200, admin 400 |
| `/api/reports/pdf` | GET | 3 | admin 200, teacherOne 200, teacherOne 403 |
| `/api/reports` | GET | 3 | admin 200, teacherOne 200, viewAsOne 200 |
| `/api/system-recovery` | GET | 2 | admin 200, viewAsOne 403 |
| `/api/system-recovery` | POST | 1 | admin 503 |
| `/api/test-jobs` | POST | 1 | admin 404 |
| `/api/zoom-hosts` | GET | 2 | admin 500, teacherTwo 403 |
| `/api/zoom-import` | GET | 4 | admin 200, teacherOne 200, teacherTwo 403, viewAsOne 200 |
| `/api/zoom-import` | POST | 2 | teacherOne 403, admin 200 |
| `/api/zoom-schedule` | GET | 6 | signedOut 401, admin 200, teacherOne 200, teacherTwo 403, viewAsOne 200, viewAsTwo 403 |
| `/api/zoom-schedule` | POST | 5 | teacherOne 403, viewAsOne 403, admin 404, teacherOne 404, admin 400 |

### 5.2 Coverage per `/api/app` action — 50/50 exercised, at different depths (generated)

**Depth:**
- **18** actions reached a success path; 9 of these were also refused for a non-member.
- **23** were exercised only through their access-denial path (a Teacher not on the Class team).
- **9** only through input validation.

**This is not a claim that every permission rule of every action is tested.** Actions with "denial path" or "validation path" prove that the same real branch runs with identical results on both Workers. They do not exercise their success paths, many of which call Zoom or Google.

| # | Action | Persona → status (legacy = Shared API) | Depth |
| --- | --- | --- | --- |
| 1 | `add_student` | teacherOne 201, teacherTwo 403 | success + denial |
| 2 | `archive_student` | viewAsOne 200, admin 200 | success path |
| 3 | `bulk_students` | teacherTwo 403 | denial path |
| 4 | `student_bulk_status` | teacherTwo 403 | denial path |
| 5 | `bulk_permanent_remove_students` | teacherTwo 200 | success path |
| 6 | `student_removal_supersession_status` | teacherTwo 400 | validation path |
| 7 | `student_removal_status` | teacherOne 400 | validation path |
| 8 | `permanent_delete_student` | teacherTwo 200 | success path |
| 9 | `edit_student` | teacherTwo 200 | success path |
| 10 | `add_teacher` | teacherOne 403, viewAsOne 403 | denial path |
| 11 | `copy_activation_link` | teacherOne 403, viewAsOne 403, admin 409 | denial path |
| 12 | `resend_activation_email` | teacherOne 403, viewAsOne 403 | denial path |
| 13 | `reset_teacher_password` | teacherOne 403, viewAsOne 403, admin 200 | success + denial |
| 14 | `edit_teacher` | teacherOne 403, viewAsOne 403, admin 200 | success + denial |
| 15 | `restore_teacher` | teacherOne 403, viewAsOne 403 | denial path |
| 16 | `delete_teacher` | teacherOne 403, viewAsOne 403 | denial path |
| 17 | `remove_teacher` | teacherOne 403, viewAsOne 403 | denial path |
| 18 | `preview_permanent_delete_teacher` | teacherOne 403, viewAsOne 403, admin 200 | success + denial |
| 19 | `permanent_delete_teacher` | teacherOne 403, viewAsOne 403 | denial path |
| 20 | `add_class` | teacherTwo 400 | validation path |
| 21 | `edit_class` | teacherTwo 403 | denial path |
| 22 | `sync_saved_class_zoom` | teacherTwo 403 | denial path |
| 23 | `retry_zoom_class_setup` | teacherTwo 403 | denial path |
| 24 | `reconcile_zoom_class_provider` | teacherTwo 403 | denial path |
| 25 | `void_empty_class_sessions` | teacherTwo 403 | denial path |
| 26 | `class_lifecycle_status` | teacherOne 200, teacherTwo 403, viewAsOne 200 | success + denial |
| 27 | `remove_class` | teacherTwo 403 | denial path |
| 28 | `restore_class` | teacherTwo 403 | denial path |
| 29 | `set_lesson_calendar_sync` | teacherTwo 403 | denial path |
| 30 | `retry_calendar_sync` | teacherTwo 403 | denial path |
| 31 | `permanent_delete_class` | teacherTwo 403 | denial path |
| 32 | `enrol_student` | teacherTwo 403, admin 200 | success + denial |
| 33 | `remove_enrolment` | teacherOne 200 | success path |
| 34 | `class_roster` | admin 200, teacherOne 200, teacherTwo 403, viewAsOne 200, viewAsTwo 403 | success + denial |
| 35 | `search_students` | admin 200, teacherOne 200, teacherTwo 403 | success + denial |
| 36 | `schedule_lesson` | teacherTwo 403 | denial path |
| 37 | `edit_scheduled_lesson` | teacherTwo 409 | validation path |
| 38 | `ensure_regular_occurrence` | teacherOne 400 | validation path |
| 39 | `lesson_cancellation_state` | teacherOne 400 | validation path |
| 40 | `cancel_lesson` | teacherTwo 403 | denial path |
| 41 | `restore_lesson` | teacherTwo 403 | denial path |
| 42 | `start_session` | teacherTwo 403, teacherOne 201 | success + denial |
| 43 | `edit_session` | teacherTwo 409 | validation path |
| 44 | `refresh_shared_sessions` | teacherOne 400 | validation path |
| 45 | `session_roster` | teacherOne 404, teacherOne 200, teacherTwo 404 | success path |
| 46 | `deactivate_qr` | teacherTwo 403 | denial path |
| 47 | `set_attendance` | viewAsOne 200 | success path |
| 48 | `save_lesson_note` | teacherOne 200 | success path |
| 49 | `edit_closed_attendance` | teacherTwo 404 | validation path |
| 50 | `close_session` | teacherOne 200 | success path |

Also: `app:unknown-action` → 400; `app:malformed` → 400; `app:signed-out` → 401.

---

## 6. Database adapter results

- **The real `lib/database.ts` → `PostgresD1Database` (`pg`) runs unchanged** on a local Hyperdrive binding to local PostgreSQL 16 (`BRIGHTPATH_DATABASE=postgres`). That covers the real transactions, batch writes and the `observeDatabase` commit observer.
- Writes exercised identically on both sides include:
  - login side effects, `edit_teacher`, `reset_teacher_password` tokens
  - `enrol_student` / `remove_enrolment`, `add_student`, `edit_student`, `archive_student`
  - the attendance lifecycle: `start_session` (201, QR URL) → roster → `set_attendance` (Teacher View) → `save_lesson_note` → `close_session`
  - `qr-settings`, the Google preference / disconnect, the Zoom import `IGNORED` mapping
  - `permanent_delete_student`, `bulk_permanent_remove_students` (with recovery snapshots)
- **Not used:** the guarded `ENVIRONMENT=test` adapter path and D1. D1 schema drift is documented in the contract §7.

---

## 7. Provider integration boundaries

| Provider / service | In the Shared API build | Local behaviour in this phase |
| --- | --- | --- |
| Zoom accounts 1 and 2 (`lib/zoom-api.ts`) | Same modules, same env names | No credentials. `zoom-hosts` → 500, `zoom-import` → 200 with both accounts `ERROR`; identical to legacy. No Zoom request made |
| Google Calendar | Same modules | No OAuth credentials; `connect` → 503; the revoke call in `disconnect` was attempted and **blocked**, the same on both sides |
| Resend email | Same modules | `ENVIRONMENT` is not `staging`, so email paths refuse (503/500), identical to legacy. No email sent |
| `TeacherUpdates` Durable Object | Bound **cross-script**; class not exported | Local in-memory namespace in a stand-in host Worker |
| R2 `SYSTEM_BACKUPS` | Same code | Not bound → 503 "Independent backup storage is not configured.", identical to legacy |
| Hyperdrive / PostgreSQL | Same adapter | Local Hyperdrive → local PostgreSQL only |
| Cron `scheduled()` | Delegated, **no trigger configured** | Invoked manually in the local test only |

The legacy Worker remains the only deployed owner of every external service.

---

## 8. Legacy application compatibility

- No change to the frontend, app business logic, permissions, authentication, schema, migrations, Worker configs, workflows or secrets.
- The only files changed outside `apps/api` and the new test/doc:
  - `package.json`: adds the `build:shared-api` and `test:shared-api` scripts
  - `eslint.config.mjs`: ignores `apps/**/dist/**` and `apps/**/.runtime/**`
  - `scripts/build-shared-api.mjs`: new
  - CI test inventory
- The root build is unaffected: the root vinext app still uses `./app`.
- The root type-check stays at its 41 pre-existing errors.

---

## 9. Build and test evidence (Linux, Node 24.22.1, sqlite3 3.45.1)

| Check | Result |
| --- | --- |
| `npm run build:shared-api` (independent API build) | PASS: 28 `λ` routes, exit 0 |
| Legacy build (`npm run build`) | PASS |
| `npm run test:shared-api` | **13/13 PASS**: golden 6 (181/181 identical steps) + runtime 7 |
| Contract test `tests/shared-api-worker-contract.test.mjs` | 7/7 PASS |
| Full `npm test`, CI inventory, shards, aggregate, lint, type-check, diff, markers | See the PR description |

**Local harness lessons, recorded so later stages don't repeat them:**
- **Dynamic imports:** the legacy build uses dynamic `import()` chunks, so Miniflare needs an explicit module list.
- **Redirects:** `dispatchFetch` follows redirects by default; the harness uses `redirect: "manual"` so the real 303 from the OAuth callback is compared.
- **Midnight:** the fixture lesson window is clamped inside the current Malaysia day so it never straddles midnight.
- **Concurrency:** the two suites share one Postgres port and runtime directory, so they run one at a time.

---

## 10. Remaining blockers (unchanged from the contract unless noted)

1. **No deploy configuration yet.** It needs hand-written `wrangler.<worker>.staging.jsonc` files (contract §10). The plugin-generated config still contains `legacy_env`, which the top-level wrangler 4.144.0 rejects.
2. **No portal audience enforcement.** It needs the approved `auth_sessions.portal_audience` migration (contract §5). Any valid session currently works through either entrypoint.
3. **Portal-aware URLs not done:** emails, QR, Teacher reset links and the Google OAuth callback (contract §10, stage 3B-3).
4. **Durable Object and Cron:** cross-script binding and Cron handover on the real platform are unverified (contract §8, §9).
5. **Product decisions A–D** from contract §3 are still open.
6. **Not in CI:** the golden and runtime suites need two builds plus a local PostgreSQL server, so they run through `npm run test:shared-api`, not the CI shards. The static contract test does run in CI. Running the golden suite in CI is a follow-up decision.
7. **Coverage depth:** 32 of 50 actions were exercised only through denial or validation paths (§5.2). Success paths that call Zoom or Google need provider fixtures.

**Recommended next step (needs approval):** stage 3B-2 (portal audience: reviewed migration files plus a `getUser` gate on the API entrypoints only), or 3B-3 (portal-aware URLs). Neither requires deployment.
