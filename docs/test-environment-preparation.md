# Test environment resource preparation — 2026-10-26

Baseline main: `24214b2f9ed8391e15d7610529164faa10e87d0a`.
Branch: `safety/configure-test-resources`. Deployment remains unconditionally blocked by `scripts/deploy-test.mjs`.

## Resource identity and scope

Read-only Cloudflare API inspection of exactly Hyperdrive `355b4c451fc6461084d681e1bbaec672` returned name `brightpath-test-db`, origin `db.gglcsbjuctkumorhlqsw.supabase.co`, PostgreSQL port 5432, database/user `postgres`. This directly identifies Test project `gglcsbjuctkumorhlqsw`; no pooler, alternate host, VPC service or Access origin was returned. No password was requested or logged. This is point-in-time origin metadata verification, not a database connectivity test or proof of API-token permissions. Recheck immediately before any future deployment; reject drift with `checkTestHyperdriveOrigin` after projecting only the documented origin fields.

Test config binds `HYPERDRIVE` to that exact ID and `SYSTEM_BACKUPS` to `brightpath-system-backups-test`. No local connection override, remote development binding, provider secrets, callbacks, routes, public previews or cron is allowed. Bucket/Worker readiness and GitHub Environment secret availability were supplied by the owner; token scope and existing remote Worker settings were not independently verified. No remote resource was changed.

All Test HTTP routes return 503 `TEST_SANDBOX_NOT_VERIFIED` before database, R2, application handler or provider access. Test scheduled events return before creating a database adapter or background work, including attendance auto-finalize. This intentionally makes the prepared Test app unavailable until a separate sandbox-safety change is reviewed. Credentials cannot override this guard. Teacher branches retain their existing execution path. Zoom, Google Calendar, email and all jobs remain disabled in Test.

Impact: infrastructure and recovery bindings directly; conditional Zoom/Calendar/email/attendance are quarantined. Historical data, teacher resources and business rules are protected. Consulted live Notion QA coverage page (last edited 2026-10-17); relevant manual IDs: INF-01–04, REC-01–04, RF-03, ZM-06, CAL-03, INV-02. These deployed/runtime cases remain NOT RUN.

## Empty Supabase schema review

No live database queries, migrations, bootstrap or data imports were executed.

The existing staging migration runner is NOT a complete empty-database bootstrap. `_legacy-untracked.json` excludes five historical artifacts: `0003_email_notifications_v1`, `0006_teacher_scheduling_preferences`, `0007_lifecycle_recovery`, `0008_lesson_substitute_teacher`, `0010_zoom_scheduling`. Offline PostgreSQL execution confirms journal-only replay fails at `0012_zoom_provider_account_identity` because `brightpath.zoom_booking_requests` is missing. Do not run staging migration/baseline/bootstrap workflows against Test or falsely record unapplied migrations as complete.

An in-memory PGlite fixture with Supabase role names (`anon`, `authenticated`, `service_role`) successfully replays all retained SQL artifacts in filename order through `0031_attendance_all_marked_grace`, yielding core class/account/provider/calendar/email tables and zero accounts. This is prerequisite evidence, not a production-ready bootstrap procedure or live Supabase security validation.

Before initializing Test, prepare a separately reviewed, Test-only bootstrap runner/plan that:

1. Pins and checks the exact Test hostname/project before opening a connection; accepts only a Test-specific credential, with no staging fallback.
2. Confirms the intended empty `brightpath` schema and migration history; creates the schema, tables, indexes, constraints and all legacy prerequisites in validated order.
3. Records hashes/history only for SQL actually applied, then proves the normal journal runner is idempotent against that baseline. Avoid duplicate execution of legacy prerequisites on existing databases.
4. Compares the resulting schema to `db/schema.postgres.ts` and application requirements, verifies role grants/RLS and non-exposure of internal application tables, and runs Supabase security advisors.
5. Creates only a synthetic Test admin and synthetic fixtures; never copies teacher records, credentials, Zoom IDs, Calendar links or backups. Review bootstrap script safety independently.

## Remaining gates before Test deployment

- Review Draft PR and obtain passing Linux CI (full tests, lint, build); no merge is authorized here.
- Verify Test API token permissions, account isolation, GitHub `test` Environment protections and exact secret names. The presence of Test-prefixed secrets alone does not establish restricted authority.
- Recheck Test Hyperdrive origin, bucket identity, Worker bindings/secrets/triggers, and external build/deploy hooks. Never use teacher resources for diagnostics.
- Separately authorize and validate the empty Test schema bootstrap above.
- Review sandbox-only provider credentials/callbacks and synthetic-data safeguards before replacing HTTP quarantine. Keep scheduled jobs disabled until separately verified.
- Preserve the unconditional Test deployment block until an explicitly authorized, reviewed follow-up replaces it with fixed-SHA Test-only release checks. Approve first deployment separately, then record deployed SHA and run the relevant Test QA cases. Teacher release remains a separate decision.

## Validation record

- Focused isolation, workflow, Worker quarantine and offline empty-schema tests: 50/50 PASS.
- Standalone build and final full lint: PASS. Lint reports two existing unused-variable warnings.
- Installed Wrangler JSON schema: PASS. Isolation checker: PASS. Deployment blocker: expected exit 1 with `TEST_DEPLOYMENT_BLOCKED`, before remote operations.
- Full `npm test`: executed on Windows/Node 24 and FAILED. Initial CRLF checkout: 1,082 passed, 446 failed, 1 skipped. Retry while correcting local LF checkout: 1,650 passed, 266 failed, 1 skipped (229 seconds for tests). Existing harness errors include `exports is not defined`, Windows Vite path resolution (`C:\C:\...`) and missing SQLite CLI. These runs are not full-suite PASS and do not prove every failure is platform-only; passing Linux CI is required. Linux CI on code commit `99c9dc8` passed install, lint and build and was still testing at this record. Deployed/provider QA remains NOT RUN.
- Diff and conflict-marker checks: PASS at preparation. No teacher config, workflow, database SQL, migration history, dependency or lockfile changes.
