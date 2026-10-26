# Test runtime role proposal — NOT EXECUTABLE / NOT PROVISIONED

Historical PR300 proposal. The current Test-only implementation and native provisioning evidence are in [test-runtime-provider-implementation.md](test-runtime-provider-implementation.md). Its guarded, transaction-bound signed-query gateway replaces the previously unresolved runtime access design; ordinary application authorization remains on the server. Follow the newer evidence/status rather than treating this original proposal as current provisioning state.

Target only: Supabase `gglcsbjuctkumorhlqsw`, exact direct host `db.gglcsbjuctkumorhlqsw.supabase.co`, database `postgres`, Hyperdrive `355b4c451fc6461084d681e1bbaec672`. Proposed role: `brightpath_test_runtime`. No SQL from this proposal has been run remotely. This is intentionally not an auto-applied migration or a provisioning command.

## Evidence and compatibility blocker

`lib/database.ts` selects Hyperdrive; `lib/postgres-d1-adapter.ts` opens a client per operation/batch, begins a transaction with `SET LOCAL search_path TO brightpath, public` and UTC, executes parameterized queries, commits or rolls back, and closes. It does not run schema migrations or assume a DDL role. These transactions are compatible with a restricted role if the required data policies exist. Session-level authorization settings are unsafe with pooled connections; all context must be transaction-local.

`lib/server-auth.ts` authenticates application sessions stored in `accounts`/`auth_sessions`. Routes perform Main Admin, Teacher, Teacher View, class ownership and exact Substitute checks. BrightPath currently does not use a Supabase JWT as the PostgreSQL session principal. Therefore `auth.uid()` alone cannot authorize these queries. Authentication queries need narrowly scoped pre-authentication access before an actor is established.

`scripts/bootstrap-test-database.mjs` enables RLS on all application and receipt tables and revokes API/PUBLIC grants. Read-only live catalog confirms zero policies and no runtime role. PostgreSQL denies a non-owner's RLS-protected access without an applicable policy even after SELECT/INSERT/UPDATE/DELETE grants. Do not fix this by `BYPASSRLS`, ownership, role membership in `postgres`, `DISABLE ROW LEVEL SECURITY`, `USING(true)` or blanket SECURITY DEFINER helpers.

The bootstrap's repeat validator currently rejects *any non-owner grants*. Legitimate reviewed runtime grants will therefore intentionally fail that old validator. A future provisioning change must version the expected ACL/policy receipt, preserve the original 33-artifact digest, and test both pre-provision and post-provision states. Do not weaken bootstrap validation to accept arbitrary roles or policies. Migration and runtime identities must remain separate.

The disposable test also confirms a concrete trigger dependency: INSERT on `teachers` first fails because the invoker identity guard reads `teacher_permanent_removals`. Granting SELECT on that table then reaches the expected RLS denial on the teacher INSERT. A future policy must let the guard see the required tombstones: a policy that hides them could silently defeat identity reuse protection even after permission errors disappear. QR revoke triggers have similar cross-table requirements. Test the behavior, not just successful queries.

## Minimum privilege envelope to review

This is a ceiling and evidence map, **not permission to grant CRUD on all tables**. Generate and review a per-table/per-command list from current runtime SQL and execute real authorization fixtures before provisioning.

| Resource / capability | Demonstrated consumer | Proposed restriction |
| --- | --- | --- |
| CONNECT to Test `postgres` | pg client / Hyperdrive | Only Test credential; no Teacher/Production host/role membership |
| USAGE on `brightpath` | every runtime prepared query | No schema CREATE or ownership; fixed transaction-local search path; assess existing PUBLIC defaults without altering project-wide defaults here |
| account/session lookup and session writes | `server-auth`, login/logout, activation/reset routes | Narrow pre-auth lookup and token-consumption contract; no unrestricted password/account enumeration; requires a designed trust boundary |
| Teacher/Student/class/slot/team/enrolment rows | `app/api/app/route.ts`, lesson materialization | SELECT/INSERT/UPDATE/DELETE only where an actual action requires it; preserve shared Student pool and Teacher-owned Class rules, immutable historical rows |
| lessons/attendance/QR credentials | app/QR/download routes, auto-finalize | SELECT and action-specific DML; exact occurrence actor/teacher/substitute checks; trigger-induced QR revocation must remain permitted; no TRUNCATE/DDL |
| Zoom mapping/booking/import/restore receipts | Zoom lifecycle modules and routes | Exact slot/account/meeting/occurrence scope; no receipt fabrication by browser; unknown outcome reconciliation and imported identity preservation |
| Calendar connections/OAuth state/links | Google OAuth and sync modules | Per-actor session-state consumption, per-teacher token and calendar access; no cross-teacher token reads |
| email deliveries and operations | email/access/booking modules | Claim/update only for approved Test recipient and action; do not enable bulk scheduled jobs |
| audit/recovery/operation tables | lifecycle and `system-recovery` | Append/update exact job receipts; backup SELECTs and selective/full restore DML require explicit Main Admin operation scope, not blanket runtime authorization |
| `drizzle` and `brightpath_test_bootstrap` | migration/bootstrap scripts only | No runtime USAGE, table/sequence/function privileges or ownership |
| application sequences | schema/migrations | No app SERIAL/nextval dependency found. Drizzle journal's SERIAL is migration-only: no sequence grants needed for runtime today |
| functions/triggers | migration0021 teacher identity guard; migration0023 QR revision/revoke | Keep invoker semantics; trigger body table access still subject to caller privileges/RLS. Do not broadly grant all function EXECUTE or introduce SECURITY DEFINER. Review existing trigger dependencies in disposable PG17 |
| role flags | runtime login | NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, NOREPLICATION; no privileged membership/SET ROLE path, no table/schema ownership. Password separately provisioned; never in SQL/source |
| migrations/bootstrap/role management | operator tooling | Separate owner/admin session, unavailable to Worker. No ALTER DEFAULT PRIVILEGES giving future tables unrestricted runtime access |

## Required design before executable provisioning

Design and review a Test-only database authorization boundary that can enforce action/actor/occurrence predicates without trusting a browser or forgeable session GUC as sufficient authority. Separate pre-authentication token lookup/consumption and privileged Main Admin restore/background operations from ordinary Teacher queries. A custom GUC can convey context but an unrestricted SQL caller can set it; document that trust limitation and use constrained entry points/credentials if the threat model includes arbitrary SQL execution. Avoid broad policies that merely repeat `ENVIRONMENT=test`.

Implement transaction-local context in both `execute` and `batch` if that approved design requires it. Derive the actor from authenticated server context, never request `role` fields. Retain batch atomicity, rollback/close on errors, concurrent QR locks, trigger checks and no settings leakage over pooled connections. Neither ordinary requests nor cron should get bootstrap permissions.

Before live provisioning, use disposable PostgreSQL **17.11** with full bootstrap and synthetic data to test the entire grant/policy matrix: login/activation/reset; Main Admin vs Teacher vs Teacher View vs exact Substitute; shared Student identities; slot/team ownership; historical Attendance/Notes; QR trigger effects; Calendar token isolation; Zoom receipts/import identity; backup/restore; batch rollback; context leakage/reuse; forbidden DDL/TRUNCATE/schema creation; denied metadata access; all role flags and transitive memberships. Test the unchanged bootstrap plus versioned post-provision repeat receipt. The included PGlite test establishes the current default-deny blocker only, not this future matrix or PG17 compatibility.

Only after independent review and separate explicit authorization: provision Test role/policies and password, verify using the actual role, then update Test Hyperdrive and independently verify authenticated role/project/TLS. No rollout to Teacher Staging or Production is part of this proposal. Do not change current `checkTestHyperdriveOrigin` acceptance of the *observed current* `postgres` origin to imply runtime approval; the new runtime identity contract explicitly rejects it.
