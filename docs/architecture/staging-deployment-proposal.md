# BrightPath Phase 6 — Staging Deployment Proposal

## 1. Executive summary

**PROPOSAL ONLY — deployment is not approved by this document.**

Prepare three independent Staging Workers while retaining `brightpath-attendance-staging` as the operational legacy system and rollback destination. No Worker was deployed, migration executed, database connected, provider called, email sent, R2 object accessed, binding changed, DNS/OAuth registration changed, traffic switched, Durable Object transferred or Cron ownership changed during this task. Production is outside scope. Test Website bootstrap maintenance and deployment are explicitly excluded.

| Baseline | Evidence |
| --- | --- |
| Repository | `longshao200/brightpath-attendance` |
| Exact fetched `origin/main` and documentation base | `36aedf1a8bd0bc8d7ab632ea5bde737759e7af0e` |
| Branch | `docs/staging-deployment-proposal` |
| Review date | 12 November 2026, Asia/Kuala_Lumpur |
| Cloudflare metadata inspection | Approximately 03:38 MYT on 12 November (19:38 UTC on 11 November 2026) |
| PR #316 | VERIFIED merged; merge `0b2d52b6fa8e33e8544b1554e0cf168ad263d90b` |
| PR #317 | VERIFIED merged; merge `5aa3fd1fdb9ecb6fe6bbfac1fe3b2be866bb4250` |
| PR #318 | VERIFIED merged; merge equals the exact documentation base above |

**Recommendation:** approve the proposal for independent review, then resolve hostnames, migration/backup readiness, deployment execution ownership and provider gates before separately authorizing execution. Keep `PORTAL_ACCEPT_LEGACY_SESSIONS` unset/off. Deploy the API before either frontend, and apply migration 0033 before any portal login. Do not dispatch the existing legacy release workflow to deploy the split system.

### Evidence labels and limits

- **VERIFIED** means directly inspected source at the exact base, GitHub merge metadata, or explicitly identified read-only Cloudflare control-plane metadata. It does not imply runtime success.
- **INFERRED** means a proposed sequence or expected consequence derived from inspected implementation; it needs the stated deployment/QA evidence.
- **UNVERIFIED** means no direct runtime/provider/database evidence was collected. Missing evidence is never PASS.

All future actions in this proposal are **INFERRED recommendations**, subject to separate approval. Every §11 runtime case is currently **BLOCKED — not executed; deployment and QA approval pending**.

### Source and context register

VERIFIED source inspected: [AGENTS.md](../../AGENTS.md), [change impact map](../qa/change-impact-map.md), [complete backend integration report](complete-backend-integration-report.md), [backend extraction contract](backend-extraction-contract.md), [audience implementation](portal-audience-auth-implementation.md), all four Staging configs in §3, `apps/api/worker/entry.ts`, `apps/api/portal-binding.mjs`, `apps/portal-frontend/worker/frontend-entry.ts`, `lib/server-auth.ts`, `lib/portal-audience.ts`, `lib/portal-urls.ts`, `worker/index.ts`, `lib/teacher-updates-object.ts`, migration 0033, migration runner, build scripts and `.github/workflows/*`.

Live Notion context was read from [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8), [Development Progress](https://app.notion.com/p/3ea8e92e6ba781d7a676cde56e26d57c), and [Phase 2 Architecture Specification](https://app.notion.com/p/4158e92e6ba78159be9cff48827d8e09). Those pages contain older source/deployment recommendations; fetched GitHub/source evidence governs current implementation. This proposal supersedes the integration report's ambiguous ordering (deploy then migrate), its proposed new-portal OAuth QA using the legacy callback, and any suggestion that Test bootstrap or Cron handover is a prerequisite here. No Notion content was changed under this documentation-only/read-only remote scope; a progress writeback remains pending.

The integration report records local and mocked comparisons, including all 28 route handlers, 181 golden comparison steps and provider mocks. Their recorded PASS results are **source-reported historical evidence**, not tests rerun by this proposal and not evidence of deployed Staging behavior. VERIFIED GitHub metadata: PR #318 head validation [run 43085991197](https://github.com/longshao200/brightpath-attendance/actions/runs/43085991197) completed successfully. This proves the reported run conclusion for that PR head, not Staging deployment. The workflow lookup for the main merge SHA returned no PR-triggered runs; that endpoint is first-page/PR-only and establishes neither a release history nor a CI PASS for main.

## 2. Three-Worker architecture

```mermaid
flowchart LR
  T[Teacher browser] --> TF[Teacher Frontend]
  A[Main Admin browser] --> AF[Admin Frontend]
  TF -->|API: TeacherPortalApi| API[Shared API]
  AF -->|API: AdminPortalApi| API
  API --> HD[Staging Hyperdrive / PostgreSQL]
  API --> R2[Staging SYSTEM_BACKUPS]
  API -->|cross-script TEACHER_UPDATES| DO[Legacy-owned TeacherUpdates]
  L[Legacy Staging / rollback] --> HD
  L --> R2
  L --> DO
  CR[Cron every minute] --> L
```

VERIFIED: named entrypoints establish trusted request-scoped audience. Frontends forward `/api/*` and WebSocket upgrades through `API`, strip client identity headers through the shared helper, preserve the original Request and upstream Response, and return a generic correlated 502 when the binding throws. The API default export returns 404; only its named entrypoints serve portal handlers. No new public API URL is required.

Both frontends currently serve the same existing UI pages. Page visibility is not a permission boundary; server role, audience, membership and Teacher View checks remain authoritative. The split shares existing Staging data/provider identities with legacy; it is not an isolated second database or a safe place for uncontrolled test writes.

## 3. Cloudflare resource inventory

### Prepared configuration — VERIFIED source

Paths in this table are repository-relative. Deployment `main` and asset paths resolve relative to each configuration's directory.

| Item | Shared API | Teacher Frontend | Admin Frontend | Legacy rollback |
| --- | --- | --- | --- | --- |
| Worker name | `brightpath-shared-api-staging` | `brightpath-teacher-portal-staging` | `brightpath-admin-portal-staging` | `brightpath-attendance-staging` |
| Source entry | `apps/api/worker/entry.ts` | `apps/teacher/worker/entry.ts` → shared frontend entry | `apps/admin/worker/entry.ts` → shared frontend entry | `worker/index.ts` |
| Root build command | `npm run build:shared-api` | `npm run build:teacher-frontend` | `npm run build:admin-frontend` | `npm run build` |
| Build output | `apps/api/dist/server/index.js` | `apps/teacher/dist/server/index.js`, `apps/teacher/dist/client` | `apps/admin/dist/server/index.js`, `apps/admin/dist/client` | `dist/server/index.js`, `dist/client` |
| Wrangler config | `apps/api/wrangler.staging.jsonc` | `apps/teacher/wrangler.staging.jsonc` | `apps/admin/wrangler.staging.jsonc` | `wrangler.staging.jsonc` |
| Config `main` | `dist/server/index.js` | `dist/server/index.js` | `dist/server/index.js` | `dist/server/index.js` |
| Service Binding | None outbound | `API` → shared API, `TeacherPortalApi` | `API` → shared API, `AdminPortalApi` | None |
| Hyperdrive | `HYPERDRIVE`, `47275361c2aa4fdfb4a511c87c4e45c5` | None | None | Same Staging Hyperdrive ID |
| R2 | `SYSTEM_BACKUPS`, `brightpath-system-backups-staging` | None | None | Same Staging bucket |
| Durable Object | `TEACHER_UPDATES`, class `TeacherUpdates`, `script_name=brightpath-attendance-staging`; no migrations | None | None | Owns class and `teacher-updates-v1` migration (`new_sqlite_classes`) |
| Cron | Explicit `[]` | No triggers/handler | No triggers/handler | `* * * * *` |
| Assets | None | `ASSETS` → `dist/client` | `ASSETS` → `dist/client` | `ASSETS` → `dist/client` |
| Images | No binding | No binding; pages use plain images | No binding; pages use plain images | No IMAGES binding in Staging config |
| Public accessibility | `workers_dev=false`, `preview_urls=false`, no routes/custom domain | `workers_dev=true`, previews false; no custom hostname approved | `workers_dev=true`, previews false; no custom hostname approved | `workers_dev=true`, previews true; preserve existing URLs |
| Dependency | Migration, existing Staging Hyperdrive/R2/legacy DO, API-only credentials | Deployed API with correct named entrypoint, assets | Deployed API with correct named entrypoint, assets | Preserve deployed version, resources, credentials, callback and Cron |

All four use `compatibility_date=2026-05-15`, `nodejs_compat`, `no_bundle=true`, observability enabled and JS/MJS module rules. No config was modified. Generated `dist/server/wrangler.json` is not the deployment source: the integration report reproduced generated `legacy_env` rejection with Wrangler 4.144.0. Use the hand-written Staging configs and locked toolchain. Observability is enabled, but explicit tracing and database placement are not configured; assess them separately without changing this proposal's baseline.

### Variables and secrets — VERIFIED names, UNVERIFIED new-Worker provisioning

**Shared API and legacy declared variables:** `BRIGHTPATH_DATABASE=postgres`, `ENVIRONMENT=staging`, `ZOOM_OCCURRENCE_QA_ENABLED=false`, empty `ZOOM_OCCURRENCE_QA_EXPIRES_AT`, `APPLICATION_VERSION=2026-09-system-recovery-v1`, existing `GOOGLE_CLIENT_ID`, and existing `GOOGLE_CALENDAR_REDIRECT_URI` shown in §10. `APPLICATION_VERSION` is not a Git SHA or deployment receipt.

**Both frontends:** no application variables, secrets, direct database credentials, Hyperdrive, R2 or DO binding. Build/deploy operator credentials must never enter frontend configuration or assets.

**API declared required secrets (seven):** `GOOGLE_CLIENT_SECRET`; Account 1 `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`; Account 2 `ZOOM_ACCOUNT_2_ACCOUNT_ID`, `ZOOM_ACCOUNT_2_CLIENT_ID`, `ZOOM_ACCOUNT_2_CLIENT_SECRET`. These are independent account identities; do not swap them.

**API additional feature requirements found in source:** `RESEND_API_KEY`, `PASSWORD_RESET_FROM_EMAIL`, `APP_BASE_URL` for reset/activation email configuration; notification sender `NOTIFICATION_FROM_EMAIL` or its password-reset sender fallback. `MAIN_ADMIN_RECOVERY_TOKEN` is needed for token-based Main Admin recovery. `MAIN_ADMIN_INITIAL_PASSWORD` is conditional first-admin bootstrap only; do not bootstrap or reset the existing administrator as part of deployment. Record an explicit owner decision if a recovery feature is intentionally unavailable. These source requirements exceed `secrets.required`; a successful deploy is not proof of email/recovery readiness.

**Pending URL variables:** `TEACHER_PORTAL_BASE_URL`, `ADMIN_PORTAL_BASE_URL`, `PUBLIC_QR_BASE_URL`; currently unset. Each configured value must be a bare HTTPS origin. Unset values preserve legacy fallback links; that is compatibility behavior, not acceptance of correct new-portal email routing. The existing Google callback is configured but a replacement URI is unapproved. `PORTAL_ACCEPT_LEGACY_SESSIONS` is unset/off and must remain so without an explicit owner decision. `SHARED_API_DIAGNOSTICS` must remain unset. `ZOOM_LIFECYCLE_V3` is unset; do not enable it implicitly.

### Read-only Cloudflare control-plane snapshot — VERIFIED, limited to metadata

Account ID `0b2ea2ac2d92ca178fc2552f519af3ca` was resolved through the connector. GET-only inspection used account listing, Worker script listing, legacy settings, schedules, subdomain settings and Durable Object namespace listing. The script list returned three entries and no pagination metadata; the exact three target names were absent. No provider endpoint or database was contacted. No secret values were requested or printed.

| Observation | Result |
| --- | --- |
| Legacy Worker | Present; `modified_on=2026-11-10T04:17:05.344203Z` |
| Three proposed Workers | Absent from returned Worker inventory; new deployment/provisioning is still future work |
| Legacy subdomain | Enabled; previews enabled |
| Legacy schedule | Exactly one returned schedule: `* * * * *` |
| Legacy Hyperdrive and R2 binding | Match IDs/names in the source table |
| Legacy DO binding / namespace | `TEACHER_UPDATES` → `e3e6282560bb4c57a3ab1cb62cf72f34`; namespace name `brightpath-attendance-staging_TeacherUpdates`; owner script legacy, class `TeacherUpdates`, `use_sqlite=true` |
| Legacy secret-name metadata | Seven declared provider secrets plus `APP_BASE_URL`, `PASSWORD_RESET_FROM_EMAIL`, `RESEND_API_KEY` present |
| Recovery/sender metadata gaps | `MAIN_ADMIN_RECOVERY_TOKEN`, `MAIN_ADMIN_INITIAL_PASSWORD`, `NOTIFICATION_FROM_EMAIL` not listed; sender fallback exists in source |

UNVERIFIED: deployed legacy source SHA, actual HTTP availability/business behavior, zone routes/custom domains, credential validity/scopes, Google registration/consent, database schema/migration history, Hyperdrive connectivity and R2 contents. Metadata presence does not prove readiness. The owner reports legacy remains operational; preserve it and obtain a fresh availability/deployment receipt before execution. This inventory does not claim that unrelated Workers in the account lack Cron triggers.

## 4. Deployment prerequisites

### Current CI and deployment workflows — VERIFIED source

| Workflow | Behavior and implication |
| --- | --- |
| `validate.yml` | PR/manual validation: Node 22 install; Node 24 two shards, inventory/contract, lint, build and tests; aggregate checks complete coverage. No deployment. It does not itself prove real provider or three-Worker edge behavior. |
| `deploy-staging.yml` | Manual fixed `release_sha`, `RELEASE TEACHERS`, main-only; install/shard/aggregate gates then `teacher-release` environment. Final build + `deploy:staging` targets **legacy `wrangler.staging.jsonc` only**. It is not a split-Worker release workflow. |
| `migrate-staging.yml` | Manual main-only job, protected `staging` environment, Node 22, `STAGING_DATABASE_URL`, `npm run db:migrate:staging`; applies all pending journal migrations. No fixed-SHA input. |
| `inspect-staging-migration-state.yml` | Read-only inspection script still connects to Staging DB. Not dispatched here; requires separate authorization under this task's DB restriction. |
| `baseline-staging-migration-history.yml` | Writes migration history; not a substitute for migration readiness and not dispatched. |
| `bootstrap-staging-admin.yml` | Writes administrator state; not part of this rollout. |
| `verify-staging-zoom-provider-identity.yml` | Separate manual job: script reads PostgreSQL mapping/schema state and Cloudflare binding-name metadata; not dispatched because real DB connections are prohibited here. It is not real Zoom API/provider behavior QA. |
| `deploy-test.yml` | Separate reviewed Test-only fixed-SHA deployment; excluded, including Test bootstrap maintenance. |

Before approval, nominate deployment operator, database recovery owner and ChatGPT Work QA owner. Choose either a separately reviewed manual split release runbook or a future approved workflow; do not modify/dispatch workflows in this task. Require exact approved SHA checks, all three independent build receipts, explicit config paths, artifact hashes, version/deployment IDs, and per-stage stop conditions. Existing main-only migration workflow can advance if main changes: freeze/recheck main and record actual checked-out SHA and SQL hash before dispatch; if it changes, stop and re-review.

Future prerequisite checklist (all runtime items UNVERIFIED):

- Verify selected Cloudflare account and least-privilege deployment identity, repository/environment protections, quota and locked Wrangler version. Do not print credentials.
- Reconfirm legacy availability, deployed version/SHA, bindings, DO namespace ID and sole BrightPath attendance Cron ownership. Save rollback instructions and baseline provider/attendance snapshots.
- Review all pending PostgreSQL migrations, especially prior 0032; don't infer its application from PR merge. Resolve history/schema drift and lock/maintenance window. Confirm backups and recovery rehearsal.
- Approve exact portal and QR origins, email destinations and callback strategy (§10). Reserve provider QA identities, inboxes, dates, accounts/calendars and safe test records.
- Provision approved API-only secrets through a separately authorized secure process; existing legacy secrets are not inherited. No credentials on frontends. Retain all legacy configuration.
- Build independently using root scripts in §3; inspect outputs and rerun split-config contract/dry-run checks locally when authorized for the release. Never deploy generated configs or accidentally invoke root `deploy:staging` for a portal.
- Require source validation plus separate edge/QA evidence. Capture failures without weakening auth, enabling diagnostic flags, or changing business rules.

## 5. Deployment order — future execution only

No action A–H was executed. A/B require separately approved readiness/database work; C–G require explicit Staging deployment/verification approval; H requires separate real-QA approval. Keep general users on legacy until the whole acceptance gate passes. Controlled verifier access to a new public frontend must be part of the approved rollout scope. VERIFIED prepared configs enable public workers.dev endpoints and do not declare a QA allowlist/access gate. Keeping general users on legacy is an operational instruction, not a technical block on new-portal login. Before E/F, the owner must explicitly accept limited-public exposure or separately approve/test an access-control plan, including OAuth and public QR compatibility; this proposal does not add one.

| Step | Future action and dependency | Required evidence / stop gate | Rollback point |
| --- | --- | --- | --- |
| A | Verify Staging prerequisites in §4, choose exact SHA, preserve legacy, approve URLs/credentials and executor | Account/resource/config identities, build hashes, legacy version/availability, backup/recovery owner. Stop for missing approval or mismatch | No change; continue legacy |
| B | Confirm PostgreSQL migration readiness, then separately authorize/apply pending reviewed migrations including 0033 (§6) | Backup receipt, pending-list review, workflow checkout SHA/hash, successful migration history and schema verification. **0033 must be committed before portal authentication** | Transaction failure: stop, verify DB state. Successful additive migration stays; legacy continues |
| C | Deploy `brightpath-shared-api-staging` using the approved build and `apps/api/wrangler.staging.jsonc` only | API deployment/version receipt, provider-secret names and exact resource metadata; no public routes, previews or Cron; correct cross-script DO binding | Keep unused API, stop rollout; legacy unchanged. Restore prior API version only if one exists |
| D | Verify API metadata, named exports, binding prerequisites and health strategy below | API has no public health URL. Before frontends, control-plane/artifact checks only; end-to-end invocation is deferred to G. Stop for missing entrypoint/resource | Leave users on legacy; no temporary public API route or unapproved diagnostic Worker |
| E | Deploy Teacher Frontend with `API` → `TeacherPortalApi`; depends on C/D and approved origin | Version/SHA/build receipt, assets, workers.dev/approved host, exact binding metadata; no DB/provider credentials | Stop invitation/use of Teacher portal, send users to legacy; retain Admin/legacy availability |
| F | Deploy Admin Frontend with `API` → `AdminPortalApi`; depends on C/D | Same receipts; `AdminPortalApi` exact match; preserve Teacher View on Admin host | Stop Admin portal use; return Main Admin to legacy |
| G | Verify Service Bindings through both deployed frontends under approved smoke scope | `/api/auth/me` signed-out gives 401 with `user:null`, rather than a binding 502; static page/assets load; approved role logins give 200 and correct identity. Capture correlated errors, cookies and versions. Check legacy remains available | Binding/auth error: stop rollout and use legacy. Do not weaken audience checks |
| H | Only after separate QA approval, ChatGPT Work executes §11 and real providers | Every case PASS/FAIL/BLOCKED with exact deployed versions/SHA; independent review before inviting users | Any blocker holds acceptance; use §12 |

Health limits: `/api/auth/me` is an existing identity endpoint, not a comprehensive health/readiness endpoint. A signed-out 401 verifies forwarding/handler reachability but bypasses database lookup and proves no database/provider readiness. Authenticated reads and controlled mutations belong to approved smoke/QA scope; `GET /api/app` may bootstrap/materialize data and must not be called as a supposedly read-only health probe. A default API 404 is expected and does not validate named entrypoints. No health endpoint is invented here.

## 6. Migration 0033 plan

VERIFIED file: [0033_auth_session_portal_audience.sql](../../drizzle-postgres/0033_auth_session_portal_audience.sql), registered in `drizzle-postgres/meta/_journal.json`. VERIFIED file SHA-256: `ebe5b76b771a979ad67d77318a2200942f2474c822aa2e9750a01b45fbdf2c5d`.

```sql
ALTER TABLE brightpath.auth_sessions
  ADD COLUMN portal_audience text DEFAULT 'LEGACY' NOT NULL;
ALTER TABLE brightpath.auth_sessions
  ADD CONSTRAINT auth_sessions_portal_audience_check
  CHECK (portal_audience IN ('LEGACY', 'TEACHER', 'ADMIN'));
```

- Existing rows and inserts omitting the column receive `LEGACY`. `NOT NULL` forbids null; the CHECK permits exactly the three case-sensitive values. Teacher API logins explicitly insert `TEACHER`; Main Admin API logins insert `ADMIN`.
- Legacy session creation omits the column and legacy reads do not select it. **INFERRED compatibility:** legacy runs before/after this additive migration and existing valid sessions remain usable there. A constant default normally avoids a table rewrite on supported PostgreSQL versions, but ALTER still takes a lock and constraint validation may scan rows; plan a bounded window. Database version/size/lock behavior are UNVERIFIED.
- The CHECK is an integrity rule, not an authorization boundary. Audience, actual role, expiry, account/teacher status and session version are enforced in source. Migration success does not enable legacy session acceptance on the API.

### Proposed execution and verification contract

1. **Before any migration:** database owner confirms Staging target and current schema/history using separately authorized access, including whether 0032 and other earlier migrations are pending. Record exact SQL SHA-256 and pending plan; stop for drift or an unexpected pre-existing column/constraint. Do not blindly replay 0033, which is not `IF NOT EXISTS`.
2. **Backup:** obtain a fresh restorable PostgreSQL backup/PITR recovery point with timestamp, target identity, retention, integrity verification and a restore rehearsal to an approved isolated destination. Capture roles/schema/history needed for recovery. An application R2 backup alone is not proof of full PostgreSQL/schema/session recovery. Define a recovery point objective and recovery time objective before execution; values require owner approval. Quiesce new portal writes and bound legacy writes if required by the recovery plan.
3. **Method after separate approval:** use `migrate-staging.yml` on frozen/rechecked main, which runs `npm run db:migrate:staging` using the protected `STAGING_DATABASE_URL`. The runner loads the journal and hashes SQL, applies **all pending** migrations in order, runs each migration's statements plus its history insert inside its own BEGIN/COMMIT and attempts ROLLBACK on failure. It uses a one-connection pool. It is not a single-file 0033 executor and not one transaction over the entire pending plan. Do not dispatch until every pending change is reviewed.
4. **Before API use:** verify `portal_audience` is `text`, `NOT NULL`, default `LEGACY`; CHECK name, validated status and exact expression; existing session counts/account references/expiry unchanged; every existing audience is allowed; exactly one corresponding SQL hash in `drizzle.__drizzle_migrations`; no unexpected pending migrations. Capture sanitized query output and execution SHA/run URL.
5. **Behavior verification in approved QA:** legacy login creates `LEGACY` and still works; portal logins create their intended audiences; wrong-role login creates no session. Invalid audience and null insert rejection should be rehearsed in an isolated database or an explicitly approved rollback-only transaction, never by leaving invalid records in Staging.
6. **Failure:** stop API rollout. A failure within 0033 should roll back its column, CHECK and history row together; confirm this before retry. Earlier migrations may already have committed. Diagnose locks, timeouts, permissions, connection loss and schema/history drift; reconnect outcome must be checked by the database owner. Do not baseline or edit history to hide a failure.
7. **Recovery:** if migration succeeded but application fails, leave the additive column in place and use legacy. If schema/data are damaged, stop writers and have the database owner restore/reconcile an approved backup/PITR recovery point, including intervening attendance/provider changes. No automatic down migration, column drop or blind replay. Database restore requires separate explicit approval.

Future read-only verification examples for the authorized database owner (not run here):

```sql
SELECT data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema='brightpath' AND table_name='auth_sessions'
  AND column_name='portal_audience';
SELECT conname, convalidated, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid='brightpath.auth_sessions'::regclass
  AND conname='auth_sessions_portal_audience_check';
SELECT portal_audience, count(*)
FROM brightpath.auth_sessions GROUP BY portal_audience;
```

No real Staging/Supabase/Hyperdrive connection or migration was attempted. Test Website bootstrap is not a dependency.

## 7. Authentication rollout

VERIFIED: `lib/server-auth.ts` and `lib/portal-audience.ts` bind sessions to audience and actual account role. Teacher login through the Teacher entrypoint requires `TEACHER`; Admin login requires `MAIN_ADMIN`. Valid credentials in the wrong portal receive 403 without session creation. A valid token presented to the wrong entrypoint is treated as unauthenticated (401; `/api/auth/me` specifically returns `user:null`). User-controlled portal/role headers do not establish identity.

| Concern | Validation requirement after approval |
| --- | --- |
| Correct logins | Teacher → `TEACHER`; Main Admin → `ADMIN`; each sees own authorized data |
| Audience enforcement | Explicitly replay opposite-portal test token; ordinary browser host isolation alone does not test server enforcement |
| Legacy transition | API flag unset/off; a replayed `LEGACY` token rejected even for matching role. Legacy remains usable with its own session |
| Flag decision | Only owner may approve enabling `PORTAL_ACCEPT_LEGACY_SESSIONS="true"`, with duration, purpose, matching-role negative tests and removal plan. Proposal does not enable it |
| Session revocation | Logout revokes current row; password reset/account recovery/admin recovery revoke account sessions across audiences; version/status checks remain enforced |
| Logout | VERIFIED current route clears only `brightpath_session` and revokes its row. Teacher View cookie may remain, but its signature is tied to the revoked token; verify no effective Teacher View survives and WebSocket renewal fails. Cookie cleanup beyond this is a separate code change |
| Password/reset/recovery | Approved single-use links go to correct portal; prior sessions invalid, expired/replayed links refused; existing passwords still work before reset |
| Teacher View | Enter/exit on Admin origin and ADMIN session only; effective Teacher scope with MAIN_ADMIN actor; forged cookie fails; Calendar OAuth/settings and system recovery restrictions preserved |
| Expiry | Expired/revoked sessions fail APIs and socket renewal; existing sockets may live until the short lease expires, so verify bounded closure |
| Cookies | `brightpath_session` and Teacher View cookies: no `Domain`, `Path=/`, `Secure`, `HttpOnly`, `SameSite=Lax`; host-only with independent host jars |

**Outage avoidance order:** verify/backup DB → commit 0033 and verify schema/history → deploy API with legacy acceptance off → deploy frontends → verify role logins and cookies → separately approved QA → controlled user invitation. Tell users they must log in again at each new portal. Do not revoke all legacy sessions or redirect legacy traffic to force migration. Host-only cookies do not travel to new hosts, and enabling the flag would not transfer them automatically. Rollback sends users to the legacy URL and allows fresh legacy login; it does not copy portal cookies.

## 8. Provider readiness

No real Zoom, Google, Resend or R2 object operation was performed. Metadata and historical mocks cannot satisfy these gates. All provider tests need explicit later authorization, reserved accounts/resources and ChatGPT Work evidence from both UI/network and provider state.

### Zoom — separate Account 1 and Account 2 readiness

For **each** account verify credential-name mapping, owner-approved tenant/host identity, app activation/scopes, allowed hosts, licensing and availability under future provider authorization. Do not assume Account 1 success proves Account 2. Capture account key + host + meeting ID + occurrence ID, without tokens/start URLs.

- Meeting creation: one new permitted Class/booking produces exactly one meeting on the chosen account and intended dates/recurrence.
- Imported meeting reuse: import an approved existing meeting, preserve account + meeting ID, and prove zero duplicate creates. The same meeting number with the wrong account must not be relinked.
- Extra approval: Teacher request is pending without booking; Teacher approval denied; Main Admin approval books once. Repeated submit/approval must be idempotent.
- Replacement: preserve exact Regular source linkage and occurrence boundaries. Exercise Zoom-to-Zoom and approved cross-platform rules; never change unrelated recurring siblings/history.
- Cancel/restore: inspect the exact occurrence and current approved restore policy. Cross-platform Zoom-origin replacement preserves the original provider identity; remove/restore must not silently mutate/delete the preserved meeting. If original time is reused, approved conflict handling must block atomically rather than disturb the other booking.
- Provider identity/idempotency: retry the same mutation ID and reconcile uncertain outcomes before retrying creation; compare before/after counts and logs. Avoid deliberate real-provider failures unless explicitly approved.
- `ZOOM_LIFECYCLE_V3` remains unset; known occurrence-edit refusal `MANUAL_REBOOKING_REQUIRED` is expected for that path. Enabling V3 or changing restore rules requires separate review.

### Google Calendar

Readiness requires approved Teacher origin, exact callback URI registered on the intended OAuth client, consent/test-user readiness, API scopes, designated test calendar and valid API-only client secret. **Keep the legacy callback registered and functional.**

The currently configured callback targets legacy (§10). A Teacher-portal login has a host-only cookie and session-bound OAuth state; completing its new connection on the legacy host is not a valid acceptance strategy. Mark new-portal OAuth connection QA BLOCKED until the new callback is approved, registered, configured and verified. Existing stored connections may permit refresh/sync, but that is UNVERIFIED and not proof of new connection success.

Later validate state binding/single use, callback, token refresh after actual expiry, event create/update/cancel on the designated calendar, idempotent retry without duplicate events, disconnect/revocation, and reconnect. Teacher View must not view/connect/disconnect the teacher's OAuth connection; it may trigger permitted lesson sync using the stored connection. Capture provider event ID/calendar identity and before/after state, never tokens or authorization codes. Disconnect/recovery affects shared legacy data too; scope it to test teachers.

### Email / Resend

Legacy metadata confirms `RESEND_API_KEY`, `PASSWORD_RESET_FROM_EMAIL` and `APP_BASE_URL` names, not validity, delivery, new-API provisioning or sender-domain verification. Verify sender ownership, approved inboxes, quota, notification sender fallback and API-only configuration later.

Run separate activation, Teacher password reset, account recovery, Main Admin password reset and token-based admin recovery tests. Activation/reset links must reach Teacher origin; Main Admin links/recovery must reach Admin origin; links must be single use/expire correctly and never contain secrets in retained screenshots. Verify actual delivered inbox content and application outcome, not only Resend acceptance. `MAIN_ADMIN_RECOVERY_TOKEN` was absent from legacy metadata: token-based admin recovery is BLOCKED until the owner explicitly provides or declines that capability through a separate secure process. Do not change the actual Main Admin credentials for QA without explicit approval; use supervised recovery or an approved test plan.

### R2 / SYSTEM_BACKUPS

The same Staging bucket name is configured and present on legacy metadata. API binding and permissions remain UNVERIFIED until deployment. Later Main Admin manual backup must produce a healthy recovery-point record and corresponding object with expected size/hash/format; verify retrieval/integrity through approved tooling. Teacher and Teacher View are denied. Confirm legacy-created backups remain readable by API recovery and API-created backups remain readable by legacy; use isolated restore rehearsal to establish compatibility. Do not restore over the shared Staging database during ordinary QA. Keep scheduled backups owned by legacy; manual backup must not imply Cron handover.

## 9. Durable Object and Cron plan

### TeacherUpdates — retain namespace and ownership

VERIFIED control plane: legacy owns SQLite namespace `e3e6282560bb4c57a3ab1cb62cf72f34`, class `TeacherUpdates`. VERIFIED source: `worker/index.ts` exports the class, the legacy config owns migration tag `teacher-updates-v1`, and the new API config uses a **cross-script** binding with `script_name=brightpath-attendance-staging`, no local class export or migrations. Frontends have no DO binding. Deployment must resolve to that exact namespace; matching a class name alone is insufficient.

VERIFIED source behavior: authenticated `/api/updates` checks Origin; it subscribes through `getByName(user.id)` with a 60-second lease. Post-commit mutation publication uses the existing update-recipient mechanism and `waitUntil`; DO revision/epoch and mutation ID support reconciliation. An alarm closes expired leases. Account identity, effective Teacher View scope and audience must all survive frontend forwarding.

Future acceptance: compare resolved namespace IDs in deployed bindings; open legacy, Teacher and Admin/Teacher View sockets; publish approved scoped mutations from each client; verify correct recipient revision/epoch, mutation ID and automatic UI refresh without reload. Verify reconnect, ping/pong, lease renewal, alarm expiry, signed-out/wrong-audience/expired-session rejection, Origin rejection and no cross-teacher leakage. Edge `getByName`, RPC `notify`, WebSocket fetch and alarm behavior remain UNVERIFIED despite historical local tests.

Rollback: return clients to legacy and close/reconnect portal sessions. Do not transfer/reset/delete namespaces, replay DO migrations, remove bindings or redeploy the legacy owner during this task. A later approved API binding correction/version rollback may be appropriate; no namespace transfer is needed for routing fallback. DO-2 transfer is explicitly excluded and requires a separate retirement proposal/rehearsal.

### Cron — legacy only

VERIFIED source plus legacy metadata: minute Cron remains on legacy. API config is explicitly empty; frontends have no Cron. Do not manually invoke `scheduled()` as a health check. Existing handler performs finalization and, under its Staging/PostgreSQL minute gates, reminders/materialization/backups. Those real effects were not tested here.

A future handover is **not part of this rollout**. Only after successful Staging validation and separate approval: record task receipts, disable legacy trigger first and verify removal/propagation, then enable API trigger and verify only one owner, no duplicate reminders/backups and catch-up. Allow a planned gap rather than overlap; catch-up completeness must be demonstrated, not presumed. Handover rollback would disable API and verify removal before restoring legacy. Do not run either sequence now.

## 10. Domain and OAuth requirements

No domain is invented or approved by this proposal. Worker names are not approval of public origins. Frontend configs allow workers.dev access once deployed; record actual returned URLs, then obtain owner approval before using them for canonical links or OAuth. The API must remain private, with no public route/custom domain/preview URL.

| Pending value | Required approval/contract |
| --- | --- |
| `TEACHER_PORTAL_BASE_URL` | Exact bare HTTPS origin for Teacher frontend, activation/reset/sign-in and Teacher Calendar callback host |
| `ADMIN_PORTAL_BASE_URL` | Separate exact bare HTTPS origin for Admin frontend, admin recovery and review links |
| `PUBLIC_QR_BASE_URL` | Stable public HTTPS origin that serves `/qr` and `/api/qr`; teacher host may be chosen only by owner decision |
| `GOOGLE_CALENDAR_REDIRECT_URI` | Exact approved Teacher origin plus `/api/google-calendar/callback`; full URI is approved separately from the three bare origins |

Existing configured legacy callback (VERIFIED source):

`https://brightpath-attendance-staging.shaolongho22214.workers.dev/api/google-calendar/callback`

Its actual Google registration is UNVERIFIED. Preserve that configured URI and existing registered callbacks throughout transition.

Future exact operator sequence after hostname approval:

1. Record selected origins, target Workers, account/zone ownership, existing DNS records, collision checks and TLS coverage. If workers.dev origins are selected, no customer DNS change is needed; verify returned hostnames instead.
2. For chosen custom hosts, separately authorize Workers Custom Domains in the intended Cloudflare zone, mapped Teacher → Teacher Worker and Admin → Admin Worker; map QR to its approved serving Worker. Inspect/approve conflicting-record replacements before applying them. Cloudflare Custom Domains create/manage the required DNS record/certificate; verify the resulting DNS target, TLS issuance and HTTPS path routing. Do not invent a CNAME target or create a public Shared API domain. If the owner chooses route-based hosting instead, prepare a separate reviewed origin/DNS/route plan; it is not interchangeable with Custom Domains.
3. Leave existing legacy hostname, `/qr`, `/api/qr`, callback and traffic intact. Verify old QR tokens at their original issued URLs through expiry/deactivation; changing the public base affects new links only. Do not rewrite issued links or redirect POST/callback traffic blindly.
4. In the existing intended Google OAuth client, **add**, do not replace, the approved exact Teacher callback URI to Authorized redirect URIs. Review consent/test users and authorized origins only if required by the configured client flow. Capture registration evidence without credentials.
5. Separately authorize setting the three approved portal URL variables and new callback URI on the Shared API, preserving legacy `APP_BASE_URL` fallback and legacy callback settings on the legacy Worker. No provider credentials belong on frontend Workers. Validate HTTPS-origin parsing and exact OAuth URI equality.
6. Complete approved Teacher-portal OAuth round trip, session/state/refresh/event tests, email-link tests and QR continuity before accepting the callback move. Keep legacy registration until an explicit later retirement decision.

These steps require future DNS/OAuth/configuration approval. None was performed.

## 11. Staging QA test contract — ChatGPT Work handoff

**Current result for every case: BLOCKED (not run; deployment and separate QA/provider approval pending).** This is an executable future contract, not a PASS report.

Common prerequisites **P0**: approved QA scope/time window and test-data cleanup policy; deployed SHA and all three version IDs recorded; 0033 verified; approved origins/callback/credentials; fresh recoverable backup; legacy operational; legacy-only Cron; named bindings/DO ID confirmed. Use isolated browser profiles for Teacher A, Teacher B, Main Admin, Student/signed-out and Teacher View, approved synthetic learners/classes/weekly slots, provider accounts/calendars/inboxes and non-conflicting future dates. Production identities/data/providers must not be used accidentally.

Common evidence **E0** for every case: case ID, environment/origin, source SHA plus Worker version/deployment IDs, role/effective role, MYT/UTC timestamp, sanitized steps/network status, observed vs expected result, screenshots/video, fixture/entity IDs and relevant correlation/provider IDs. Redact passwords, cookies, OAuth codes, tokens, private meeting start URLs and personal data. Capture before/after records through separately authorized evidence access. Work must stop on unexpected external writes or historical-data changes and request owner direction; no destructive cleanup or provider deletion by assumption.

Common criteria **C0**, applied separately to each row: **PASS** only when all specified expected results and required E0/row evidence are observed; **FAIL** for an observed mismatch, including unauthorized access, duplicates, wrong provider identity, historical mutation or broken rollback; **BLOCKED** when prerequisites, access, approvals, provider observation or safe fixtures are missing. An unattempted case stays BLOCKED in this release gate. No badges/unit tests substitute for provider evidence.

| ID / coverage | Preconditions beyond P0 | Steps | Expected result | Evidence beyond E0 | PASS / FAIL / BLOCKED |
| --- | --- | --- | --- | --- | --- |
| QA-01 Teacher login/logout (AUTH) | Active test Teacher A; valid and invalid credentials | Login on Teacher host; open identity/dashboard; logout; replay old test token against identity endpoint | TEACHER identity/session, authorized scope; invalid password rejected; logout clears session cookie and old token gets 401; any retained Teacher View cookie has no authority | Sanitized Set-Cookie attributes, identity/status and session receipt | C0; PASS requires logout replay rejection |
| QA-02 Main Admin login/logout (AUTH) | Approved admin identity and supervised access | Login on Admin host; inspect identity/admin controls; logout and replay | MAIN_ADMIN actor/ADMIN session; logout invalidates current session | Identity/status and cookie clearing | C0; wrong role or surviving session = FAIL |
| QA-03 Wrong-portal login (AUTH) | Both valid roles; baseline session counts | Submit Teacher credentials to Admin and Admin credentials to Teacher | 403, no successful session/cookie or session-row creation | Network response plus authorized session-count evidence | C0; missing row evidence = BLOCKED |
| QA-04 Audience/header isolation (AUTH) | Separate valid TEACHER, ADMIN and legacy test tokens; flag off | Explicit controlled token replay in opposite portal and legacy-token replay in each; add forged identity headers | Opposite/LEGACY tokens 401; headers cannot elevate; host jars remain isolated | Endpoint/status matrix and flag metadata, no token values | C0; ordinary cookie isolation alone is insufficient |
| QA-05 Teacher View (AUTH/TCH/CAL) | Admin session and active Teacher A/B | Enter Teacher A view on Admin; perform permitted scoped view/action; try admin-only and Calendar settings/connect/disconnect; exit; try forged view on Teacher portal | MAIN_ADMIN actor/Teacher effective scope on Admin only; restricted routes 403; no Teacher B leakage; exit restores admin | Projection, denied responses and unchanged OAuth connection | C0; unexpected privilege or connection write = FAIL |
| QA-06 Revocation/expiry (AUTH) | Approved test account sessions in multiple audiences; safe expiry fixture or natural wait | Expire test session; revoke current session; reset/recover test account as permitted; retry APIs and socket renewal | Expired/revoked invalid; account reset revokes all its audiences; unrelated accounts remain valid; socket closes within lease behavior | Before/after session/version receipts and closure timeline | C0; unavailable safe expiry/revocation access = BLOCKED |
| QA-07 Class create/edit (CLS-02/03/04/05, TIM-01, HIS-03) | Synthetic Class with multiple slots and historical fixture | Create Class/slots; edit one future slot time/teacher/platform through supported flow; inspect sibling slots, past attendance/notes, timetable and peers | Stable unaffected slot IDs; correct future change; past lessons/history unchanged; no reload required | Before/after slot/lesson/history snapshots | C0; unintended sibling/history change = FAIL |
| QA-08 Regular attendance (LES/HIS/QR) | Eligible enrolments with same-name students distinguished by ID | Open exact Regular session; manual and QR check-in; finalize via approved normal flow; inspect History | One result per correct student/session, authorization enforced, counts/provenance preserved | Student/session IDs, attendance/History comparison | C0; identity collision/duplicate = FAIL |
| QA-09 Replacement (LES-02/ZM/CAL) | Exact Regular source and approved platform matrix | Create Replacement; inspect source status/link/date; cancel/remove/restore per approved flow; compare siblings and history | Exact source linkage; no recurring slot creation; provider-aware approved lifecycle only; history preserved | Source/replacement IDs, provider occurrence/event before/after | C0; unsupported combination awaiting decision = BLOCKED |
| QA-10 Extra and approval (LES/ZM) | Free approved times; Teacher and Main Admin | Create non-Zoom Extra; separately request Zoom Extra, attempt Teacher approve, then Admin approve; retry same approval | Own-date Extra; Zoom pending creates nothing, Teacher denied, Admin books once | Request/lesson/meeting IDs and counts by account | C0; duplicate booking or bypass = FAIL |
| QA-11 Substitute (LES/AUTH/QR) | Exact Substitute assignment; non-team teacher | Access assigned occurrence/QR; try siblings and restricted Class/Zoom meeting-link actions | Exact-occurrence permissions; unchanged current restriction: non-team substitute has no Zoom Schedule meeting link; no broader access | Permission matrix and occurrence IDs | C0; product change requests are separately reviewed |
| QA-12 Cancel/Restore (LES/ZM/CAL) | Regular/Replacement/Extra test occurrences and approved restore rules | Cancel one occurrence; compare provider, attendance eligibility and siblings; restore; exercise approved occupied-time conflict safely | Exact occurrence only; current provider restore policy; conflicting restore atomic; no other booking disturbed | State/provider before/after, unchanged sibling IDs | C0; unclear expected provider policy = BLOCKED |
| QA-13 Zoom Account 1 (ZM) | Approved Account 1 host/importable meeting | Create one meeting, import existing meeting, retry same mutation, inspect provider and app mapping | Correct Account 1/host; import reuse zero creates; retry no duplicate | Provider account+meeting+occurrence IDs, before/after counts | C0; absent provider-side evidence = BLOCKED |
| QA-14 Zoom Account 2/identity (ZM) | Separate approved Account 2 host/meeting | Repeat QA-13 on Account 2; attempt wrong-account import; reconcile a safe retry | Correct Account 2; wrong identity refused; no accidental cross-account relink/duplicate | Account-scoped provider state and refusal | C0; Account 1 PASS cannot substitute |
| QA-15 Calendar OAuth (CAL) | New Teacher callback approved/registered/configured; legacy registration retained | Connect on Teacher host; complete callback; test state replay/foreign session; inspect selected calendar | Session-bound single-use state; correct Teacher settings return; no token exchange for invalid state | Sanitized redirect URI/state outcome, connection evidence | C0; legacy-only callback for new portal = BLOCKED |
| QA-16 Calendar lifecycle (CAL-03) | Connected dedicated Teacher calendar and approved sync fixtures | Create/update lesson; wait for token expiry/refresh; retry; cancel; disconnect; attempt Teacher View controls | Correct event identity/content, refresh succeeds, no duplicates; disconnect revokes/removes connection; Teacher View denied | Real calendar event IDs and before/after snapshots, redacted refresh outcome | C0; UI “Synced” alone = BLOCKED |
| QA-17 Email activation/reset/recovery (INV/AUTH) | Approved inboxes/sender and portal origins; explicit admin-recovery scope | Send activation, Teacher reset/account recovery, Admin reset/recovery; open links, reuse/expire safely | Delivered correct-host links; activation creates no automatic session; single use/expiry; reset revokes relevant sessions | Delivered inbox messages with tokens redacted, host/role outcomes | C0 per subcase; unsafe admin reset scope or missing token = BLOCKED |
| QA-18 QR old/new/mobile (QR-01) | Existing safe legacy QR token and new test lesson/student | Scan existing legacy URL on mobile; issue/download new QR at approved base; check in; deactivate/restart and retry stale token | Old URL remains reachable while valid; new host correct; eligible check-in once; revoked/stale token denied; no history loss | Mobile capture, issued host, token-safe session IDs and attendance | C0; old-link breakage = FAIL |
| QA-19 PDF reports (RPT-03/HIS) | Known historical attendance and role-scoped periods | Download/view PDF from each authorized portal and Teacher View; compare counts, selected period/student/class; attempt unauthorized scope | Correct PDF/content disposition, scope, counts and historical data; denied access where required | Sanitized PDFs, response headers and source totals | C0; altered totals/scope = FAIL |
| QA-20 WebSocket/live updates (RF-01/RF-04) | Legacy+Teacher+Admin/Teacher View clients open on approved fixtures | Subscribe; mutate from each portal/legacy; inspect revision/mutation IDs and peer refresh; reconnect; test Origin/wrong-audience/expiry and lease | Authenticated 101 only; same namespace/epoch, correct recipients, post-commit refresh without reload; expiry closes/renewal fails | WS frames, namespace metadata, timestamps and UI recording | C0; missing edge alarm/lease evidence = BLOCKED |
| QA-21 R2 manual backup (REC/INF) | Approved backup-write scope, quota and isolated recovery destination | Main Admin creates manual recovery point; verify object integrity/metadata; list/read via legacy and API; attempt Teacher/TV; rehearse restore only if separately approved | Healthy object/record match; cross-version format compatibility; denied Teacher/TV; no shared-DB restore | Recovery-point/object IDs, hash/size, compatibility/isolated-restore receipt | C0; object exists without recovery proof is insufficient |
| QA-22 Legacy rollback (INF/AUTH/QR) | Legacy version/URL/callback intact; migration 0033 applied | Stop new portal use; open legacy in its own jar, re-login if needed; inspect class/attendance/history, QR and live updates; approved provider read checks | Legacy remains functional with additive schema and new shared data; old QR/callback retained; Cron/DO ownership unchanged | Legacy version/identity, resource metadata and before/after evidence | C0; routing fallback cannot repair corrupted DB/provider state |
| QA-23 Binding/assets/error gate (INF) | Both frontend deployments and API receipts | Check binding metadata; load pages/assets; signed-out identity probe then approved login; inspect generic error behavior if safely reproducible without remote mutation | Correct named entrypoints, 401/200 as applicable, no DB secrets in assets, errors generic/correlated | Binding receipt, asset/network hashes and sanitized errors | C0; no injected real binding break without separate approval |

Map to existing change-impact families: AUTH, INV, TCH, CLS, LES, TIM, HIS, QR, RPT, CAL, ZM, RF, REC and INF. QA-xx IDs are proposal-local contracts, not claims of additions to the canonical test catalog. Known open product decisions from the integration report (Teacher-team removal rights, Teacher View write scope, substitute limits, role-neutral shared students, database support and shared page shells) are preserved, not approved anew.

QA completion requires all mandatory cases and provider subcases PASS or an explicit owner-approved exception with risk and follow-up. No test cleanup may delete real meetings, calendar events, R2 objects or history without its own agreed scope. Hand evidence and failures to independent review; do not auto-merge, release or switch traffic.

## 12. Rollback plan

**First response:** pause portal use and new writes, record timestamps/correlation IDs/affected entities, preserve evidence, notify the owner through the agreed incident process, and direct users to the retained legacy URL. This proposal does not execute incident notifications or routing changes. Users may need fresh legacy login; no cookie copying or audience-flag workaround.

| Failure | Proposed containment and rollback | What fallback cannot repair |
| --- | --- | --- |
| Shared API unavailable | Stop both portal sessions; use legacy; later approved rollback to prior known-good API version if available (first deploy has none) | Writes already committed or external side effects |
| Teacher Frontend failure | Stop Teacher portal use and return Teachers to legacy; approved frontend version rollback if a prior version exists | Shared backend/DB corruption |
| Admin Frontend failure | Return Main Admin to legacy; preserve Teacher service if independently healthy; rollback Admin version only when approved | Admin recovery configuration or provider side effects |
| Service Binding failure | Generic correlated 502 expected; use legacy; compare service/entrypoint metadata and approved build; later approved binding/config correction | Missing schema, invalid secrets or damaged resources |
| Authentication failure | Stop portal rollout, verify 0033/audience/role/cookies/URLs and secret-name readiness; use legacy login; leave LEGACY acceptance off | Reset/recovery already revoked legacy sessions; account damage needs account/DB recovery |
| Database migration failure | Stop new API use; DB owner verifies transaction/history/schema. If intact, legacy continues. If damaged, quiesce all writers and execute separately approved recovery plan (§6) | Routing cannot restore schema/data. Never auto-reverse/drop column |
| Zoom/Google failure | Pause affected provider actions in both interfaces as needed; retain account+meeting/event receipts; use legacy only for independently verified safe workflows; reconcile provider and DB before retry | Duplicates, moved/deleted provider resources, revoked tokens, or wrong-account mappings need explicit provider/data reconciliation |
| WebSocket failure | Return clients to legacy subscriptions; preserve namespace and owner; inspect cross-script binding/auth/Origin/leases/publication, then separately approve fix/version rollback | Namespace loss or missed data reconciliation; namespace transfer/reset is not a routine rollback |

Migration 0033 is additive: a successful migration remains during code/routing rollback. A PostgreSQL restore may discard attendance or other writes since the recovery point and diverge from provider changes; only the database owner may choose recovery point, writer freeze, reconciliation and restart after approval. Worker code rollback never rolls back Hyperdrive/R2/DO/database/provider state.

Legacy uses the same DB, R2 and DO: fallback is useful for API/frontend/binding regressions, not an independent data backup. Preserve original legacy deployment/version and configuration; do not redeploy current main to legacy as a reflex. No DNS reversal is normally needed when only new hostnames were added and legacy traffic was never switched. If a future traffic change is approved, its exact reversal must be reviewed before that change.

## 13. Risk register

| ID | Evidence / risk | Impact | Mitigation / release gate | Owner |
| --- | --- | --- | --- | --- |
| R1 | VERIFIED source: portal queries require 0033; real schema UNVERIFIED | Authentication outage | Commit/verify migration before portal use; legacy retained | DB owner + operator |
| R2 | VERIFIED: migration workflow applies all pending changes and follows main | Unreviewed migrations or SHA drift | Freeze/recheck SHA, pending list/hash, backup and checkout receipt | DB owner |
| R3 | VERIFIED: new Workers absent; legacy secrets not inherited | Provider/email/recovery unavailable | API-only provisioning separately approved; runtime proof | Operator |
| R4 | VERIFIED source: legacy callback + host-only new portal cookie | New Calendar OAuth fails | Approve/register new Teacher callback before new-portal connect QA; retain legacy | Owner + OAuth admin |
| R5 | VERIFIED: portal origins unset; fallback links legacy | Wrong portal in emails/QR/recovery | Approve exact origins and prove delivered links/old QR continuity | Owner |
| R6 | VERIFIED: cross-script DO prepared, edge behavior UNVERIFIED | Missing live refresh or session leakage | Exact namespace receipt and QA-20; no transfer | Operator + Work |
| R7 | VERIFIED: legacy Cron active, API scheduled handler exists | Duplicate reminders/backups if later enabled | Empty new triggers, no handover in this release | Operator |
| R8 | VERIFIED: root deployment workflow targets legacy | Accidental legacy replacement | Explicit split execution runbook/config paths; no root release dispatch | Operator |
| R9 | VERIFIED: shared DB/providers/resources | QA or recovery damages rollback data | Approved safe fixtures, backups, reconciliation; no assumption of isolation | Owner + Work |
| R10 | VERIFIED historical toolchain issue, generated `legacy_env` | Build/upload failure | Locked tools, hand-written configs, independent build/dry-run receipts | Operator |
| R11 | VERIFIED source: LEGACY flag off; role enforcement required | Cross-portal access or user confusion | Re-login plan, negative token replay tests, explicit owner-only flag decision | Owner + Work |
| R12 | UNVERIFIED real provider identity/idempotency/restore | Duplicate meetings/events, wrong accounts | Separate account tests, exact IDs, no blind retry | Work + owner |
| R13 | VERIFIED: token-based admin recovery secret absent in legacy metadata | Recovery unavailable | Explicit secure configuration/feature decision before recovery acceptance | Owner |
| R14 | VERIFIED source: both portals serve same pages; open product decisions | UI confusion or changed permission expectations | Preserve guards; record unresolved decisions; no implicit policy change | Product owner |
| R15 | UNVERIFIED live legacy SHA/availability and backup restorability | Rollback not actually usable | Fresh receipts and QA-22 before accepting portals | Operator + DB owner |
| R16 | VERIFIED historical mocks/local tests only; main PR-run lookup empty | False deployment/QA confidence | Separate source, CI, deployed and provider evidence; no inferred PASS | Independent reviewer |
| R17 | VERIFIED frontends are public on workers.dev with no declared QA allowlist | Users may reach incomplete portals before acceptance | Owner accepts exposure or separately approves access protection before E/F; preserve OAuth/QR reachability | Owner + operator |

## 14. Approval checklist and review handoff

Approval of this document is **not** authorization to execute its steps. Record who approves each gate, exact SHA, permitted operations and scope/time window.

- [ ] Independent reviewer accepts source/resource inventory and resolves material inaccuracies.
- [ ] Owner selects exact Teacher/Admin/public QR origins and new Google callback; old QR URLs/callback remain supported.
- [ ] Owner confirms API LEGACY acceptance stays off, or issues an explicit bounded transition decision.
- [ ] Operator confirms exact Cloudflare account, resource IDs, legacy deployed version/availability and unchanged Cron/DO ownership.
- [ ] DB owner approves full pending migration plan, 0033 ordering, lock window, backup/PITR, recovery objectives and restore evidence. No Test Website bootstrap dependency.
- [ ] Owner approves API-only secret provisioning and recovery capability; no frontend database/provider credentials.
- [ ] Separate deployment authorization identifies exact SHA, manual split runbook or reviewed workflow, individual build/config/artifact receipts, operator, stop conditions and rollback.
- [ ] Separate DNS/OAuth/URL-change authorization precedes any such remote mutation.
- [ ] API → Teacher → Admin deployment and approved smoke gates complete, with version IDs and no public API route/new Cron/DO transfer.
- [ ] Separate ChatGPT Work authorization defines real Staging/provider QA, test-data writes, provider fixtures and cleanup/recovery limits.
- [ ] QA-01–23 and mandatory provider subcases have evidence-backed PASS or explicit reviewed exceptions; legacy rollback demonstrated.
- [ ] Independent reviewer accepts remaining risks before any user invitation/traffic change. Production, Cron handover, DO transfer and legacy retirement require separate future proposals/approval.

### Documentation validation record

This section records checks for the documentation change, not Staging acceptance. No runtime/provider PASS is implied.

| Check executed in this task | Result |
| --- | --- |
| Documentation structure, local relative links, code fences | PASS: 14 required sections and 23 QA contracts |
| `npm run lint` | PASS: zero errors, two existing unused-variable warnings in `app/page.tsx` and `components/zoom-import.tsx` |
| `node --test tests/split-worker-deploy-config.test.mjs tests/portal-urls.test.mjs` | PASS: 12/12 |
| `node scripts/ci/benchmark.mjs verify` | PASS: 261 files exactly once |
| `node --test scripts/ci/validation-contract.test.mjs` | PASS: 16/16 |
| Full `npm test`, including `npm run build` | PASS on rerun: 2,639 total, 2,638 passed, zero failed, one skipped; Node 24.19.0 |
| Initial full-test attempt | Failed solely on missing `sqlite3` CLI (one failure, two skips). Downloaded Ubuntu archive CLI package and extracted under `/tmp`, without system/repository dependency changes; reran with its bin directory on PATH |
| `git diff --check` and staged diff check | PASS |
| Repository conflict-marker scan and documentation scope review | PASS: no markers; only this Markdown file changed |
| Final `git fetch origin main` | Still `36aedf1a8bd0bc8d7ab632ea5bde737759e7af0e` |

The independent API/PostgreSQL/provider integration harness and three-Worker build/dry-run matrix were not rerun for this documentation-only change; their earlier results remain historical source evidence. Draft PR CI is a separate status and must be checked on its own head. Real Staging, migration and provider QA remain BLOCKED pending their separate approvals.

### Known source limitation: logout cookie cleanup

VERIFIED `app/api/auth/logout/route.ts` returns only the session-cookie clearing header from `revokeCurrentSession`. It does not call `clearTeacherViewCookie`. Do not claim both cookies are cleared. The retained Teacher View cookie is ineffective with a revoked session and cannot be reused with a new token signature. QA must verify that security property; clearing the residual cookie is a separately reviewed improvement, not a configuration change in this proposal.

### External reference basis

Cloudflare documentation was searched read-only for configuration and Service Bindings. Relevant operator references: [Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/), [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), [Durable Object bindings](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/), and [Worker rollback limitations](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). These explain platform concepts; only source/control-plane evidence explicitly identified above was verified for BrightPath. Recheck current docs and project-local CLI/schema before future execution.
