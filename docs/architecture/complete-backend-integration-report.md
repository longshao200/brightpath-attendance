# Phase 3B-2 — Complete Backend Integration & Validation (local only)

| Item | Value |
| --- | --- |
| Base `origin/main` | `5aa3fd1fdb9ecb6fe6bbfac1fe3b2be866bb4250` (PR #317 merge), verified before branching |
| Branch | `feature/complete-backend-integration` |
| Contract | `docs/architecture/backend-extraction-contract.md` |
| Earlier phases | `shared-api-worker-extraction.md` (3B-1A), `portal-audience-auth-implementation.md` (3B-2A) |
| Notion | Not consulted live in this phase. Decisions are taken from the repository contract (§3 A–D, §7–§10), which records the Notion-sourced rules. Notion write-back is **pending** |

## Status legend (applies to every claim below)

| Stage | State |
| --- | --- |
| **Source implemented** | Yes: portal URL model, frontend Workers, Staging deploy configs, mocks, integration suites |
| **Local tests passed** | Yes: see §10 and the PR for exact counts and commands |
| **Mock integration passed** | Yes: Zoom, Google, Resend mocks and local R2, legacy vs Shared API identical |
| **Real Cloudflare behaviour** | **Unverified.** Only `wrangler deploy --dry-run` (local, nothing uploaded) |
| **Staging** | **Not deployed** |
| **Production** | **Not deployed** |

No migration was executed against a real database, and no Test Database re-bootstrap was run. No real Supabase, Hyperdrive, Zoom, Google, Resend or R2 was contacted. No Durable Object was transferred and Cron ownership was not changed. No DNS, OAuth callback, Cloudflare resource or secret was created or changed. The legacy monolith is unchanged and still the only deployed system.

---

## 1. Final architecture

```
 Teacher browser ──► brightpath-teacher-portal-staging ─┐  Service Binding (entrypoint TeacherPortalApi)
                     (apps/teacher: UI pages + assets)   │
 Admin browser  ──► brightpath-admin-portal-staging   ──┤  Service Binding (entrypoint AdminPortalApi)
                     (apps/admin:   UI pages + assets)   ▼
                                     brightpath-shared-api-staging (apps/api)
                                     28 real app/api handlers, no public surface, no Cron
                                     HYPERDRIVE ─ same Staging Hyperdrive config
                                     SYSTEM_BACKUPS ─ same Staging R2 bucket
                                     TEACHER_UPDATES ─ cross-script to the legacy-owned namespace
 Legacy (unchanged) brightpath-attendance-staging: still serves everything today, owns the
                     TeacherUpdates class + migration and the only Cron trigger.
```

- **Frontends** (`apps/teacher`, `apps/admin`, shared code in `apps/portal-frontend`):
  - re-export the existing UI pages unchanged (layout plus 10 pages; no page partitioning, see §11);
  - forward `/api/*`, including the `/api/updates` WebSocket upgrade, unchanged through `forwardToSharedApi`;
  - the portal identity is the binding's **entrypoint**, never a header;
  - no database, R2, Durable Object, secret or Cron binding.
- **Shared API**: `apps/api` from Phase 3B-1A/3B-2A, unchanged in this phase apart from what its test harness exercises.
- **Portal URL model** (new `lib/portal-urls.ts`):
  - `TEACHER_PORTAL_BASE_URL`, `ADMIN_PORTAL_BASE_URL` and `PUBLIC_QR_BASE_URL` must each be a bare HTTPS origin, or fail closed;
  - **all three are unset everywhere.** Unset means every link keeps its legacy base exactly;
  - the email sites wired are: Teacher activation and sign-in, Teacher password reset, account recovery and forgot-password (by account role), reminders and monthly notes (Teacher), and Zoom booking review (Admin);
  - the request-origin sites wired are: the Teacher reset link, the start-session QR URL and the QR-download URL.

## 2. Database / Hyperdrive results

| Check | Result |
| --- | --- |
| Shared API on PostgreSQL 16 through a local Hyperdrive binding | PASS: every suite uses a throwaway local cluster, schema from `drizzle-postgres/*.sql` (34 files) |
| SQLite migration set (`drizzle/*.sql`, 29 files) | PASS: applied with sqlite3 3.45.1 into a scratch database |
| Schema changes in this phase | **None.** No migration added or edited |
| Staging config | The API binds the **same** Hyperdrive id `47275361…` as the legacy Staging Worker (contract test enforces equality) |
| Real Supabase / Hyperdrive | **Not contacted** |

## 3. Authentication results

- **Portal audience (Phase 3B-2A)** is unchanged, and still passes `audience.test.mjs` 10/10.
- **Through the new frontend Workers** (built output in Miniflare):
  - login on the Teacher frontend records a `TEACHER` session;
  - a Teacher login on the Admin frontend is refused with 403;
  - each frontend refuses the other portal's session with 401;
  - forged `x-brightpath-*` identity headers are stripped;
  - the cookie is host-only and `HttpOnly`.
- **WebSocket `/api/updates`:**
  - a `TEACHER` session on the Admin portal, an `ADMIN` session on the Teacher portal, Teacher View on the Teacher portal and an expired session are all 401;
  - Teacher View through the Admin portal is 101;
  - reconnect after a client close gets a fresh `ready`.
- **Unchanged:** `PORTAL_ACCEPT_LEGACY_SESSIONS` stays **unset (off)** in the Staging API config.

## 4. Zoom results (mocks only)

The mock (`apps/api/tests/provider-mocks.mjs`) is per Worker with identical deterministic state.

- **Endpoints mocked:**
  - OAuth `account_credentials`;
  - users;
  - host meetings list and create;
  - meeting get, patch and delete, including `?occurrence_id`.
- **Behaviour modelled:**
  - meetings are scoped to the account that owns them (another account gets 404 / 3001);
  - weekly occurrences are generated;
  - occurrence PATCH keeps the `occurrence_id`;
  - join URLs are on a `zoom.us` host;
  - failures can be injected, and the suite fails if an injected failure is not consumed.

Legacy and Shared API produced **identical responses and identical Zoom call logs (47 calls)**.

| Rule | Evidence (API side, asserted) |
| --- | --- |
| Accounts 1/2 | Hosts and import listing come from both accounts; a new Class on Account 2 creates on `mock-host-2a` |
| Account + meeting identity | Import with Account 2 + Account 1's meeting id gets a provider 404 and the request is refused with 400; no create |
| Reuse imported meeting, no duplicate | Import links `ZOOM_ACCOUNT_1|81000000001|LINKED`. Retry with the same mutation id returns `retried:true`. A second Class importing the same meeting gets 409 `ZOOM_MEETING_ALREADY_USED`. **0 create calls** |
| New Class | Exactly **1** create; retry, sync-saved, retry-setup and reconcile create nothing |
| Provider error / retry / reconcile | Injected 500 gives 502 `FAILED`, the association is retained, and the next reconcile is `MATCHED`; no create |
| Extra + approval | A Teacher request is `PENDING` with 0 creates. A Teacher approve is 403. The Main Admin approve with an injected verification failure gives 502, and the unverified new meeting is **deleted** (no orphan). The retry is `BOOKED` with exactly **1** live meeting, and the Extra keeps its own date. A second approve does not book again |
| Regular → Replacement | Exactly one **occurrence** PATCH on the imported meeting, never a series PATCH, no new meeting. The Replacement references its exact Regular source; removing it is also an occurrence PATCH |
| Cancel / Restore | Only the exact occurrence becomes `CANCELLED`, then `ACTIVE`; no new meeting |
| Meeting link | Team Teacher gets `AVAILABLE`; a non-member gets 403 |
| Substitute | QR download for the exact Substitute occurrence is 200 and offers only that occurrence. **Observation (unchanged, identical in both Workers):** Zoom Schedule `meeting_link` is Class-team scoped (`canAccessZoomClass` ignores the occurrence), so a Substitute who is not on the team gets no link. That is contract decision C (§11); nothing was changed |
| Edit occurrence | With `ZOOM_LIFECYCLE_V3` unset (as in **both** Staging configs), `edit_scheduled_lesson` returns `MANUAL_REBOOKING_REQUIRED` on both Workers. The V3 edit path is covered by the existing unit suite only |
| Idempotency | Mutation-id retries and repeated approvals never create a second meeting |

## 5. Google Calendar results (mocks only)

The mock covers:
- the token endpoint (authorization code and refresh);
- revoke;
- userinfo;
- calendar get;
- event POST with a custom id, with 409 on duplicate;
- event PATCH and DELETE, with deleted events kept as tombstones that return 410.

Responses and **Google call logs (34 calls) were identical**.

| Rule | Evidence |
| --- | --- |
| OAuth state | Bound to the session: a foreign session's callback gets `invalid_state` with **no** token exchange. Single use: a replay gets `invalid_state` |
| Callback | Code exchange, userinfo and calendar read; tokens stored; then the future lessons are resynced to the newly chosen calendar |
| Token storage / refresh | Expired access token gives one `grant_type=refresh_token` call, then `SYNCED` |
| Event create / update / cancel | Class creation with sync on POSTs events. A lesson preference change or retry PATCHes. Lesson cancel DELETEs the owned event |
| Failures | Injected 500 gives `FAILED` with an error code, and the retry gives `SYNCED` |
| Disconnect | Revokes the token and removes the connection |
| Ownership / Teacher View | Teacher View `GET`, `connect` and `disconnect` are all 403 |
| Redirect URI | The OAuth URL carries the configured `GOOGLE_CALENDAR_REDIRECT_URI` |

**Future Teacher Portal callback URL:** `<TEACHER_PORTAL_BASE_URL>/api/google-calendar/callback`.
- It is not registered and not configured. The Staging API keeps the currently registered legacy callback `https://brightpath-attendance-staging.<account>.workers.dev/api/google-calendar/callback`.
- Moving it needs:
  1. an approved Teacher portal hostname;
  2. registering that URI in the Google OAuth client;
  3. setting `GOOGLE_CALENDAR_REDIRECT_URI` on the API.
- The callback must then be served on the **Teacher portal host**, because it requires the Teacher's session cookie, which is host-only.

## 6. WebSocket / Durable Object results

- **Local (Miniflare):**
  - the API binds `TEACHER_UPDATES` **cross-script** to a stand-in for the legacy-owned namespace;
  - handshake, auth, Origin check, ping and pong, and post-commit publication with mutation id all work through the portal binding and through the built frontend;
  - audience, expiry and reconnect are covered in §3.
- **Staging config prepared:** `{ "name": "TEACHER_UPDATES", "class_name": "TeacherUpdates", "script_name": "brightpath-attendance-staging" }`, with **no migrations**. That is contract stage DO-1: no namespace creation, no transfer, no reset.
- **Rollback:** remove the binding from the API Worker.
- **Unverified on the real platform:**
  - cross-script `getByName`, RPC and WebSocket `fetch`;
  - lease renewal and alarm close (the 60-second lease is set by `worker/index.ts`; alarm delivery is not exercised by Miniflare tests);
  - transfer (DO-2).
- No Durable Object was transferred.

## 7. Cron results

- **Single owner prepared:**
  - the API Staging config has `triggers.crons: []`;
  - the legacy config keeps `["* * * * *"]` plus the Durable Object migration;
  - both are enforced by `tests/split-worker-deploy-config.test.mjs`.
- **Handover readiness (local):** with a due QR session, the **API's `scheduled()`** finalizes exactly like the legacy owner's. Both databases end in the same state.
- **Not forceable locally:** reminders, materialization and backups in `scheduled()` are gated by the real UTC minute (`% 5`, `% 30`). They are covered by the existing unit tests; R2 backup creation is also covered through the manual route (§8).
- **Handover / rollback runbook:** unchanged from contract §9.
  - Handover: legacy `[]` first (confirm), then API `["* * * * *"]`.
  - Rollback: reverse order.
  - Never two owners.
- Cron ownership was not changed.

## 8. Email / R2 results

**Email (Resend mock):**
- forgot-password for both a Teacher and the Main Admin, account recovery, activation resend and add-Teacher activation all produced identical Resend calls;
- with the portal variables **unset**, every link starts with `APP_BASE_URL` (legacy behaviour preserved);
- with them **set** (API variant, local only):
  - Teacher reset, activation and Teacher password-reset links use `TEACHER_PORTAL_BASE_URL`;
  - the Main Admin reset uses `ADMIN_PORTAL_BASE_URL`;
  - the QR URL uses `PUBLIC_QR_BASE_URL`.

**R2 (local Miniflare bucket):**
- manual recovery point gives 201 `HEALTHY`, and the object is present in the API's local `SYSTEM_BACKUPS` bucket;
- the list's `latest` matches it;
- Teacher View is refused with 403.

No real email was sent and no real R2 object was touched.

## 9. Cloudflare deployment readiness

**`legacy_env` issue, reproduced:**
- `@cloudflare/vite-plugin` 1.37.1 bundles wrangler 4.92.0 and writes `dist/server/wrangler.json` with `"legacy_env": true`.
- The project's wrangler **4.144.0** rejects it: `The "legacy_env" field is no longer supported`.

**Resolution (contract §10):** never deploy the generated config. Each Worker has a **hand-written** Staging config whose `main` is the build output (`dist/server/index.js`, `no_bundle: true`), following the existing `wrangler.staging.jsonc` pattern.

| Worker | Build | Staging config | `wrangler deploy --dry-run` (4.144.0, local) |
| --- | --- | --- | --- |
| Shared API | `npm run build:shared-api` | `apps/api/wrangler.staging.jsonc` | PASS: bindings TEACHER_UPDATES (defined in `brightpath-attendance-staging`), HYPERDRIVE, SYSTEM_BACKUPS, vars |
| Teacher frontend | `npm run build:teacher-frontend` | `apps/teacher/wrangler.staging.jsonc` | PASS: `env.API (brightpath-shared-api-staging#TeacherPortalApi)` and `ASSETS` only |
| Admin frontend | `npm run build:admin-frontend` | `apps/admin/wrangler.staging.jsonc` | PASS: `env.API (…#AdminPortalApi)` and `ASSETS` only |
| Legacy (unchanged) | `npm run build` | `wrangler.staging.jsonc` | PASS (unchanged) |

Validation and the guarantees the configs encode:
- `npm run check:split-worker-configs` reruns the three dry-runs. Nothing is uploaded; Wrangler's own npm "update available" lookup was the only network activity.
- Each Worker builds independently from its own directory. The frontends' CSS is byte-identical to the main app's (same content hash).
- The API has no pages and no assets.
- The frontend server bundles contain no SQL, no `auth_sessions`, no Hyperdrive and no `cloudflare:workers` env access.
- **No hostname was invented:** no routes or custom domains anywhere. The API is `workers_dev: false`; the frontends use `workers_dev: true`, mirroring the legacy Staging Worker, so Staging QA has a reachable URL once deployment is approved.
- **Deploy order when approved:** API, then the frontends (a Service Binding target must exist first).

**Locally unverified:**
- Cloudflare serves static assets before the Worker. Locally, Miniflare's hostname routes bypass its asset router, so the frontend test checks the `ASSETS` binding directly.
- The `IMAGES` binding and `/_vinext/image` are not used by the frontends (the pages use plain `<img>`).

## 10. Route / action coverage

The legacy-vs-API comparisons run on identical PostgreSQL fixtures with outbound network blocked, or mocked when the providers are on.

| Suite | Result |
| --- | --- |
| `golden.test.mjs` | **181/181** steps identical across **all 28 routes**, with all 50 actions reached at least through their guard |
| `integration.test.mjs` (new) | **89** compared steps (60 provider scenario + 29 action-path steps), **0 mismatches**; identical Zoom (47) / Google (34) / Resend (5) call logs; **0** blocked or unmocked requests; plus 14 tests in total incl. absolute-rule, Cron and portal-URL checks. Summary: `apps/api/evidence/integration-local-run.json` |
| `runtime.test.mjs` | 8/8 (adds WebSocket audience + reconnect) |
| `audience.test.mjs` | 10/10 |
| `frontend.test.mjs` (new) | 5/5: pages, assets binding, `/api` forwarding + entrypoint identity, login, WebSocket through the frontend, bindings = `API` + `ASSETS` only |

**`/api/app` actions, success vs denial:**
- **Success path evidenced for 49 of 50** (golden + integration).
- **Denial evidenced** wherever a role or team rule exists: the 10 Main Admin-only actions for Teacher and for Teacher View, team scoping, Zoom approval, and Google and recovery in Teacher View.
- **The remaining action, `edit_scheduled_lesson`:** its outcome under both Staging configs is the rule refusal `MANUAL_REBOOKING_REQUIRED`. Its V3 edit path needs `ZOOM_LIFECYCLE_V3="true"`, which is set in neither config, and is covered by the unit suite only.

**Main suite (new):**
- `tests/portal-urls.test.mjs` 5/5;
- `tests/split-worker-deploy-config.test.mjs` 7/7;
- `tests/teacher-password-reset.test.mjs`: one source-text pin updated to the new link expression. It still asserts the `url.origin` fallback; this is the only existing assertion changed.

Full `npm test`, lint, type-checks, CI inventory, shards and aggregate are in the PR. Type-check baseline: root 41 and `apps/api` 27, **identical to `main`**. The new apps report 12 each, all of them pre-existing errors in shared files. The earlier note "`apps/api` 0" in the Phase 3B-2A handoff was inaccurate; `main` itself reports 27.

## 11. Open product decisions

None of these were changed; all need an owner decision.

| # | Decision | Current behaviour (preserved) |
| --- | --- | --- |
| A | Teacher-team members may `remove_class`, `restore_class`, `permanent_delete_class`. Intended for the Teacher portal? | Allowed |
| B | Teacher View acts as the viewed Teacher for 40 actions, incl. writes and `GET /api/app` bootstrap writes | Preserved |
| C | Substitutes reach QR helpers (`qr-download`, `deactivate_qr`) but not `ensureClassAccess` actions; **also no Zoom Schedule meeting link** (observed here) | Preserved |
| D | `add_student` without a Class and shared-Student mutations are role-neutral | Preserved |
| E | **D1 support:** D1/SQLite drift is verified (contract §7). This phase neither claims nor removes D1 support; the recommendation (PostgreSQL only for Staging and Production) awaits decision | Unchanged |
| F | Portal hostnames, then `TEACHER_PORTAL_BASE_URL` / `ADMIN_PORTAL_BASE_URL` / `PUBLIC_QR_BASE_URL` and the Google callback move | Unset (legacy links) |
| G | `PORTAL_ACCEPT_LEGACY_SESSIONS` on the deployed API (transition) | Off |
| H | Per-portal page partitioning: today both frontends serve all 10 pages; the API enforces permissions | Same pages on both |
| I | `ZOOM_LIFECYCLE_V3` for Staging (enables occurrence edit) | Unset in both configs |

## 12. Known limitations

1. Mocks model only what BrightPath calls; they are not evidence of real Zoom, Google or Resend behaviour, including rate limits, real occurrence semantics, OAuth consent and email delivery.
2. Miniflare is not the edge. Cross-script Durable Objects, Service Binding entrypoints, asset-first routing, Hyperdrive and the R2 binding are unverified on Cloudflare.
3. Minute-gated Cron tasks are not forced locally (§7).
4. Existing open QR tokens keep their issued URLs. A future `PUBLIC_QR_BASE_URL` changes only **newly issued** links, and `/qr` must stay served wherever older links point.
5. Frontends and the legacy Worker would share one database and one Durable Object namespace in Staging. A session is portal-scoped (`TEACHER` / `ADMIN`) while legacy sessions stay `LEGACY`, so users must sign in again on a portal; that is the intended audience rule.
6. The two frontends are the same UI; role-specific frontend splitting is a later phase.

## 13. Rollback plan

- **Code:** revert this PR. The legacy monolith and its config are untouched, so they remain the rollback target.
- **Configs:** the new Staging configs are inert until deployed.
- **If later deployed:**
  - delete the frontend Workers, then the API Worker (reverse of deploy order);
  - the legacy Worker never stopped serving.
- **Durable Object:** remove the API's cross-script binding (DO-1). No namespace was created or transferred.
- **Cron:** the API has none. If a handover ever happened, reverse contract §9: API `[]` first, then legacy `["* * * * *"]`.
- **Links:** unset the three portal variables to restore legacy link bases immediately; issued QR tokens are unaffected.
- **Database:** no schema change in this phase.

## 14. Remaining Staging requirements (each needs explicit approval)

1. Approve the Staging deploy of `brightpath-shared-api-staging`, then the two frontends, from this PR's configs (after merge). Verify:
   - the deployed SHA;
   - the bindings in the dashboard;
   - that the legacy Worker still owns the Cron trigger and the Durable Object.
2. Run the PostgreSQL migration `0033` (Phase 3B-2A) on Staging through `migrate-staging.yml` **before** the API serves portal logins. Separately, re-bootstrap the Test database (Phase 3B-2A §1.1).
3. Real Staging QA (ChatGPT Work hand-off, PASS/FAIL/BLOCKED with SHA, role, timestamp and evidence):
   - portal logins and audience;
   - Teacher View;
   - WebSocket live updates across the legacy, Teacher and Admin portals (cross-script Durable Object);
   - Zoom Accounts 1/2 import, create, Extra approval, Replacement, cancel and restore (real provider);
   - Google OAuth with the **legacy** callback, sync, refresh and disconnect;
   - Resend emails;
   - R2 manual backup;
   - QR public flow.
4. Decisions F–I (§11), then the hostnames, the Google OAuth URI registration and the portal URL variables.
5. Cron handover (contract §9) only after the API is proven on Staging; Durable Object transfer (DO-2) only after the legacy Worker is retired.
6. Notion write-back of the verified results and decisions (pending: no live Notion access in this phase).
