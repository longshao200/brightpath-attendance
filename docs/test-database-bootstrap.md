# Test-only schema bootstrap

Prepared against main `50ebdd7c19f29cc3e9add63e2da3d5ef678263d3` after merged PR #297. The live Notion Current Requirements entry dated 2026-10-26 requires a separately reviewed offline bootstrap before any authorized Test initialization. Decision Log and QA evidence were also consulted; no conflicting infrastructure decision was found.

**This change prepares code only. No real database was connected to or initialized.** Teacher resources, Worker HTTP quarantine, unconditional Test deployment block, jobs, Zoom and Google Calendar integrations stay unchanged. The default command is offline. This is a pinned empty-schema initializer, not a general-purpose migration or repair tool.

## Reviewed SQL and execution order

`scripts/test-bootstrap-manifest.json` pins every SQL file, its SHA-256, the journal ordering/timestamps, the Test-only correction, and the expected logical catalog fingerprint. Newly added, removed, reordered or edited artifacts cause a failure until independently reviewed and repinned. SQL must use LF endings because the existing journal runner hashes raw source bytes. Use an LF checkout of the approved commit on Linux; the script rejects CRLF SQL instead of creating platform-dependent migration history.

All 32 existing PostgreSQL artifacts are replayed in filename order, followed by one Test-only correction:

| Artifacts | Review and dependency |
| --- | --- |
| 0000–0002 | Core `brightpath` schema, account/teacher/student/class/attendance tables, constraints, indexes, overnight-time constraint removal and password recovery |
| **0003 legacy** | Email delivery ledger; changes Teacher status check from PENDING to PENDING_ACTIVATION |
| 0004–0005 | OAuth/Calendar connection and lesson-link tables; no credentials or provider calls |
| **0006 legacy** | Scheduling/platform columns, login timestamp and Calendar preference columns |
| **0007 legacy** | Recovery snapshots and their foreign keys |
| **0008 legacy** | Exact-occurrence Substitute columns/foreign key |
| 0009 | Recovery points, jobs, restores and audit tables |
| **0010 legacy** | Creates `zoom_booking_requests` before later provider migrations use it |
| 0011–0013 | Zoom import identities, provider account key and one-off scheduling constraints |
| 0014–0018 | Class Model V2, team/slot mappings, start date, replacement reservation, provider ownership and assignment-mode constraints |
| 0019–0022 | Calendar recipient uniqueness/receipts, Teacher access/removal and Student removal receipts |
| 0023–0026 | QR credential tables/functions/triggers, provider meeting kind, exact replacement identity and effective QR lesson routing |
| 0027–0031 | Monthly reminder payload/type, separate parent phones, QR no-limit/manual activation and attendance ALL MARKED timestamp |
| `test_teacher_activation_default_v1` | Sets the Test Teacher status default to PENDING_ACTIVATION, matching the application schema and the 0003 check constraint. Historical 0003 changes the check but leaves an invalid PENDING default. Existing migration files are not edited. |

The historical SQL contains upgrade/backfill statements. On a verified new schema they operate on zero application rows; no teacher records, provider IDs, tokens or backups are imported. Initialization verifies that all 32 application tables are still empty before committing. Synthetic test records exist only in the offline tests. No login/admin account or seed is created by this initializer.

## Atomicity, history and repeatability

The initializer requires the authenticated session to be `postgres` in database `postgres`. It obtains a transaction-scoped advisory lock before checking schemas. `brightpath`, `drizzle` and `brightpath_test_bootstrap` must all be absent on first initialization. Existing empty, partial or unmarked schemas are refused, never dropped or overwritten. Supabase-owned `anon`, `authenticated` and `service_role` roles must already exist; the real path never creates roles.

All DDL, the Test correction, security hardening, history and final receipt commit in one transaction. Failure rolls everything back, including partially executed legacy SQL and history entries. A disconnected or failed pre-commit attempt can be rerun. A connection failure during COMMIT has an unknown outcome: inspect by rerunning the same approved plan; never assume failure means nothing committed or reset the schema.

The private Test artifact ledger records **33** successfully executed artifacts: 27 journal migrations, five legacy prerequisites and one Test correction. `drizzle.__drizzle_migrations` records exactly the **27** journal hashes and original timestamps, only after their SQL succeeds. Legacy/correction artifacts are never passed off as journal migrations. Tests prove the existing normal journal runner sees all 27 as applied and performs no migration replay.

A subsequent invocation requires the same project and plan receipt, the exact complete artifact ledger, exact journal history, the pinned catalog and private permissions. It validates and returns `initialized: false` without replaying DDL or changing application rows. Synthetic records survive repeat runs. Missing history, tampered hashes, altered columns/defaults/constraints/indexes/triggers/functions/types/sequences, extra objects, changed ownership, disabled RLS or new access grants cause a failure. The tool deliberately does not auto-repair drift or initialize an existing staging baseline.

## Permissions and RLS

The three new internal schemas grant access only to their owner. Existing schema/table/sequence/function permissions are explicitly revoked from PUBLIC, anon, authenticated and service_role. All ordinary tables, including journal and bootstrap metadata tables, have RLS enabled with no user policies. The validator also rejects grants to unexpected roles, SECURITY DEFINER functions and unsafe owner table/sequence defaults in these schemas or at global scope. It refuses incompatible project-wide defaults instead of rewriting them.

Both permission layers are tested. API roles, including a synthetic BYPASSRLS service_role, cannot access tables/functions/sequences through grants. In a rolled-back test with temporary grants, authenticated reads still return no rows and inserts fail under RLS. Ownership and full logical catalog checks cover the schema, not just table counts.

PostgreSQL table owners and BYPASSRLS roles can bypass RLS; the existing Hyperdrive origin uses postgres. This bootstrap does not provision a runtime role, change Hyperdrive credentials or claim per-Teacher SQL-level authorization. Keep the app quarantined and separately review a least-privilege runtime role and application authorization before allowing traffic. RLS here is defense in depth; it does not redesign the application's account model.

PostgreSQL globally grants function EXECUTE to PUBLIC by default; a schema-scoped default revoke cannot cancel that global default. This initializer explicitly revokes EXECUTE on every function it creates and verifies the result. Any later migration that adds functions/tables requires a separate security review and explicit hardening; the old journal runner alone is not a future security gate. Do not expose these internal schemas through Supabase Data API or Realtime. Actual Supabase API exposure/settings and security advisors remain unverified until a separately authorized Test-only check.

References reviewed: [Supabase grants, RLS and default privileges](https://supabase.com/docs/guides/api/securing-your-api), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security). Offline fixtures use PGlite 0.5.8 (PostgreSQL 18.3); this is not verification of the real project's PostgreSQL version, extension/event-trigger behavior, access settings or TLS connectivity. A real catalog mismatch rolls back; do not bypass the fingerprint or TLS checks to force success.

## Commands safe to run now

From an LF checkout with locked dependencies installed:

```sh
node scripts/bootstrap-test-database.mjs --plan
npm run db:bootstrap:test
node --test tests/test-database-bootstrap.test.mjs
```

No flag (or `--offline`) creates only an in-memory PGlite database, replays the full bootstrap, validates it and repeats it. `--plan` reads only local files and reports the plan SHA-256 and all pinned artifacts. Neither mode parses or uses database credentials, and neither constructs a pg client. There is no automatic CI workflow or deploy/migration hook for real initialization.

## Exact gates before the first real Test initialization

1. Review this Draft PR, its complete SQL/legacy/correction inventory, catalog/security tests and passing Linux CI. Separately authorize any merge; this task does not authorize one. Pin the reviewed full commit SHA. Keep Worker deployment blocked, HTTP 503 quarantine active, cron empty and providers disabled.
2. Obtain **explicit new user authorization** for initializing only `brightpath-test`, project `gglcsbjuctkumorhlqsw`. This document and the existence of `--apply` are not execution authorization.
3. In an isolated Linux operator session, check out that exact approved SHA with a clean LF worktree, install locked dependencies, and run the three offline commands above. Record the emitted plan SHA-256; do not substitute an older run's digest. Recheck the bootstrap only affects the three intended schemas, and recheck the Test deployment/HTTP guards.
4. Independently verify the Test project identity and current empty application schema in the Supabase dashboard/authorized Test metadata, the intended PostgreSQL version, expected Supabase roles/default privileges, non-exposure of internal schemas, project isolation and operator access. Do not open teacher database tools. The script will reject any pre-existing application/history/bootstrap schema instead of resetting it. It does not need other Supabase-managed schemas (`auth`, `storage`, etc.) to be empty.
5. Supply the **Test-only direct database credential** securely in `TEST_DATABASE_URL`; never paste its password into source, PRs, logs or the runbook. Required URL shape is `postgresql://postgres:<URL-encoded-Test-password>@db.gglcsbjuctkumorhlqsw.supabase.co:5432/postgres`. Shared poolers, custom hosts/IPs, teacher hosts, alternate users/databases/ports, query parameters, fragments and missing passwords are rejected. Verified TLS and hostname validation are mandatory; resolve CA/IPv6/network access without disabling TLS or changing the allowlist.
6. Set these additional non-secret environment values in that isolated session:

   | Variable | Exact value |
   | --- | --- |
   | `ENVIRONMENT` | `test` |
   | `TEST_SUPABASE_PROJECT_REF` | `gglcsbjuctkumorhlqsw` |
   | `TEST_BOOTSTRAP_CONFIRM` | `INITIALIZE brightpath-test gglcsbjuctkumorhlqsw` |
   | `TEST_BOOTSTRAP_PLAN_SHA256` | Exact digest emitted by `--plan` on the approved checkout |

   All ambient `PG*` variables must be absent; the command refuses them. Generic `DATABASE_URL` and `STAGING_DATABASE_URL` are never fallback sources. No environment variable can override the fixed host, database, username, port, verified TLS or parsed pg options.
7. Only after authorization and those checks, invoke `node scripts/bootstrap-test-database.mjs --apply` once. This is the sole real connection mode. Target/project/plan/confirmation checks occur before constructing or connecting the pg client. Capture only the redacted result, approved SHA, plan digest and timestamp. A rejected guard performs no connection. A DDL/catalog/security failure rolls back; investigate offline before retrying.
8. Rerun the same approved `--apply` command to verify `initialized: false`. Independently inspect **Test-only** schema metadata, the 33 artifact receipts, 27 journal rows, permissions/RLS, empty application tables and Supabase security advisors under the authorization. Check catalog differences against the approved offline contract rather than blindly changing it. Do not create real identities or import existing backups. Provision a synthetic Test admin/fixtures only in a separately reviewed and authorized step.
9. Clear session credentials/confirmation values. Keep Test Worker deployment and HTTP quarantine blocked. Schema success is not provider sandbox safety, deployment approval, real-role QA or teacher-release approval.

## Validation and handoff

Infrastructure/recovery impact only; relevant manual QA IDs INF-01–04 and REC-01–04. Conditional provider/access checks ZM-06, CAL-03, INV-02 and RF-03 remain NOT RUN on any deployed Test SHA. Validation results and Draft PR are recorded in the PR description. No source/CI result is represented as real Supabase initialization or provider QA.
