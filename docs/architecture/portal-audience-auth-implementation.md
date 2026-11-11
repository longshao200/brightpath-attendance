# Phase 3B-2A — Authentication & Portal Audience Separation

**Status:** implemented and verified locally only. **No migration was executed** against any real database. Nothing was deployed. Staging, Production, DNS, OAuth registrations, Zoom, `TeacherUpdates` and Cron were not touched.

| Item | Value |
| --- | --- |
| Base `origin/main` | `0b2d52b6fa8e33e8544b1554e0cf168ad263d90b` (PR #316 merge), verified before branching. No newer commits |
| Branch | `feature/portal-audience-auth` |
| Contract | `docs/architecture/backend-extraction-contract.md` §5 (portal audience), §6 (Teacher View) |

---

## 1. Schema changes

`auth_sessions.portal_audience text NOT NULL DEFAULT 'LEGACY'`, with CHECK `portal_audience IN ('LEGACY','TEACHER','ADMIN')`. The change is additive: no rename, drop, backfill or rewrite.

| Dialect | File | Journal |
| --- | --- | --- |
| SQLite / D1 | `drizzle/0028_auth_session_portal_audience.sql`: one `ALTER TABLE … ADD COLUMN … DEFAULT 'LEGACY' NOT NULL CHECK (…)` | `drizzle/meta/_journal.json` idx 24 |
| PostgreSQL | `drizzle-postgres/0033_auth_session_portal_audience.sql`: `ADD COLUMN … DEFAULT 'LEGACY' NOT NULL` (constant default, metadata-only, no table rewrite) + `ADD CONSTRAINT auth_sessions_portal_audience_check` | `drizzle-postgres/meta/_journal.json` idx 28 |
| Drizzle | `db/schema.ts`, `db/schema.postgres.ts`: `portalAudience` column + `auth_sessions_portal_audience_check` | — |

Numbering follows the existing sequences: SQLite `0027` → `0028`, PostgreSQL `0032` → `0033`. Each journal entry uses the next `idx` and a later `when`.

**Local syntax and behaviour validation (throwaway databases only):**
- **SQLite 3.45 (CLI):** all 29 files apply.
- **PostgreSQL 16 (local cluster):** all 34 files apply.
- In both, a row inserted **before** the migration became `LEGACY`; a legacy-style `INSERT` that omits the column gets `LEGACY`; `TEACHER` is accepted; `PUBLIC` is rejected by the CHECK constraint.

### 1.1 Test-environment bootstrap re-pin (approved scope expansion)

The guarded Test-environment bootstrap pins the exact PostgreSQL migration set. Adding `0033` therefore required the same re-pin that migration `0032` needed in PR #311. You approved this during the task.

- `scripts/test-bootstrap-manifest.json`: adds the `0033` artifact (sha256 `ebe5b76b…`) and journal entry. `schema_sha256` is recomputed by replaying the full plan with the bootstrap's own exported functions on local PGlite: `1b7d15d6…` → `42b4777b…`.
- **New plan digest** `9da7a257319197ba3e9fb682036e7fd937a0186a4f065ac4c463b81084269918` (was `e8351df9…`), updated wherever it is pinned:
  - `lib/postgres-d1-adapter.ts`: the Test-only runtime guard, used only when `ENVIRONMENT=test`
  - `scripts/{check-test-setup-database, complete-test-admin-setup, install-test-signing-key, run-test-private-proof, test-runtime-security}.mjs`
  - `tests/{test-admin-operator-setup, test-setup-session-pooler, test-website-release}.test.mjs`
- `tests/test-database-bootstrap.test.mjs` counts move from 34/33/28 to 35/34/29.
- `docs/test-database-bootstrap.md` counts and migration table are updated. This also fixes a stale "27 journal hashes" left by PR #311.
- `tests/staging-migration-runner.test.mjs`: the latest-tag pin is now `0033`.

**Operational consequence:** the real Test Supabase database was bootstrapped with the previous plan. After this merges, the **Test website's runtime will reject its database** (`TEST_RUNTIME_POLICY_IDENTITY_REJECTED`) on its next deploy, until an operator re-bootstraps or migrates the Test database through the existing approved procedure. That is a separately authorized action. Staging, Production and the legacy Worker are unaffected; they don't use this guard.

---

## 2. Authentication changes

- **New `lib/portal-audience.ts`:**
  - An `AsyncLocalStorage` context `{ audience: TEACHER | ADMIN, allowLegacySessions }`.
  - Set **only** by the Shared API's `TeacherPortalApi` / `AdminPortalApi` entrypoints, never by a header.
  - `sessionAllowedForPortal(context, sessionAudience, accountRole)`:
    - The audience must equal the portal's, or be `LEGACY` with the transition flag on.
    - The account's actual role must be the role the portal serves (`TEACHER` ↔ Teacher portal, `MAIN_ADMIN` ↔ Admin portal). So the flag can never let a Main Admin into the Teacher portal, or the reverse.
- **`lib/server-auth.ts`:**
  - `createSession`: with a portal context, it inserts `portal_audience` = the portal. **Without one (legacy Worker), the original statement is unchanged**; the default records `LEGACY`.
  - `getUser`: with a portal context, it also selects `s.portal_audience` and returns `null` (treated as signed out) when the session isn't allowed. **Without one, the original query is unchanged**, so the legacy Worker never reads the new column and runs identically before and after the migration.
- **Generic errors:** an audience mismatch looks exactly like no session.
  - `requireUser` routes return the existing 401 `{"error":"Please sign in."}`.
  - `/api/auth/me` returns its existing signed-out 401 `{"user":null}`.
  - No account or session detail is revealed.
- **Shared API entry:** `apps/api/worker/portal-context.ts` now uses the `lib/portal-audience.ts` store. The entry reads the transition flag `PORTAL_ACCEPT_LEGACY_SESSIONS === "true"` from the API Worker's own configuration; **default off**. Browser identity headers are still stripped (Phase 3B-1A).
- **Unchanged:** `/api/app` and all other business logic and permissions. No new `actorRole` checks.

## 3. Login behaviour (`app/api/auth/login/route.ts`)

A single check is placed **after** password verification and **before** any write or session creation:

| Portal | Account | Result |
| --- | --- | --- |
| Teacher | active Teacher (incl. `PENDING_ACTIVATION`, existing rule) | 200, `TEACHER` session |
| Teacher | Main Admin | **403** `{"error":"This account cannot sign in to this portal."}`, no session, no writes |
| Admin | Main Admin | 200, `ADMIN` session |
| Admin | Teacher | **403**, no session, no writes (no `last_login_at`, no activation or Class re-link) |
| Legacy Worker | any | unchanged, `LEGACY` session |

A wrong password still returns the existing 401 first, so the 403 is only reachable with valid credentials. The response body, cookie attributes (`Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1209600`, host-only, no `Domain`) and session hashing are unchanged.

## 4. Session audience rules

| Session | Teacher API | Admin API | Legacy Worker |
| --- | --- | --- | --- |
| TEACHER | allow | reject (401) | allow |
| ADMIN | reject (401) | allow | allow |
| LEGACY, flag off (default) | reject | reject | allow |
| LEGACY, flag on | allow if Teacher account | allow if Main Admin account | allow |
| Expired / revoked / stale `session_version` / disabled account | reject | reject | reject |
| No session | reject (protected routes) | reject | reject |

**Revocation (unchanged code, verified to cover every audience):**
- logout deletes the exact token
- `reset-password`, `account-recovery`, `reset-teacher`, `recover-admin` and `remove_teacher` delete **all** of the account's sessions

## 5. Teacher View compatibility

Behaviour is preserved; nothing in the Teacher View code changed.
- Teacher View requires a Main Admin actor; on the Shared API that means an **ADMIN** session on the **Admin portal**.
- The cookie stays host-only and is signed against that Main Admin session's token.
- The Teacher portal rejects ADMIN sessions outright, so it never applies a Teacher View cookie.
- A Teacher session with a forged view cookie gains nothing (`actorRole` stays `TEACHER`).
- Google Calendar `GET`, `connect` and `disconnect` stay 403 in Teacher View; the real Teacher still gets Google's 302 on the Teacher portal.
- Expiry: when the Main Admin session expires, Teacher View ends with it (401).

## 6. Test results (local; Linux, Node 24.22.1, PostgreSQL 16, sqlite3 3.45.1)

| Suite | Result |
| --- | --- |
| `apps/api/tests/audience.test.mjs` (new; Shared API + legacy Worker on local PostgreSQL) | **10/10 PASS**: schema; matrix with flag off; generic 401; matrix with flag on; legacy Worker unchanged; portal logins (4 combinations + pending Teacher + bad password, audience recorded, no writes on rejection); logout; password reset / account recovery / Teacher removal revoke every audience; direct API + forged headers; Teacher View enter / switch / return / expiry / invalid signature / foreign signature / Teacher-portal refusal / Google OAuth |
| `apps/api/tests/golden.test.mjs` (Phase 3B-1A) | **181/181 steps identical** (legacy `LEGACY` sessions vs Shared API role-matching `TEACHER`/`ADMIN` sessions) |
| `apps/api/tests/runtime.test.mjs` | 7/7 |
| `tests/portal-audience-auth.test.mjs` (new, main suite) | 5/5: decision table (15 cases); context isolation and immutability; legacy SQL unchanged; login check ordering; migrations + journals + schema agree |
| Existing auth/session regression tests | pass after injecting the two new dependencies into **6 source-compiling harnesses**. With no portal context they reproduce the legacy Worker; no test logic changed |
| Test-bootstrap / migration-runner tests | pass after the §1.1 re-pin |

Full `npm test`, lint, type-checks, CI inventory, shards and aggregate are reported in the PR.

## 7. Backward compatibility

- **Legacy Worker:** identical SQL for login and session lookup, so it works **before and after** the migration and accepts every audience.
- **Existing sessions:** become `LEGACY` automatically.
- **Out-of-scope changes:** the Test-bootstrap pins (§1.1, approved) and test-harness dependency injection. No frontend, permission, Zoom, Google, `TeacherUpdates` or Cron change.

## 8. Remaining limitations

1. **Migrations not executed** anywhere real; that needs separate approval. The Test database re-bootstrap (§1.1) needs it too.
2. **Transition flag policy:** when (if ever) to set `PORTAL_ACCEPT_LEGACY_SESSIONS="true"` on a deployed Shared API is an owner decision. The default is off.
3. **Portal-aware links not done** (contract §10, stage 3B-3): emails, QR, Teacher reset links and the Google OAuth callback. *Phase 3B-2: the link model is implemented with all variables unset (legacy links preserved); the Google callback move is documented, not done. See `complete-backend-integration-report.md` §1, §5, §8.*
4. **Deploy configuration not done:** the Shared API and portal Workers still have no deploy config (contract §10). *Phase 3B-2: Staging configs prepared and dry-run validated locally, not deployed. See `complete-backend-integration-report.md` §9.*
5. **Contract product decisions A–D** are unchanged.
