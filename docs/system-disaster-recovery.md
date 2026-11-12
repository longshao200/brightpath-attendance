# BrightPath system disaster recovery

## Architecture decision

BrightPath system snapshots are written as one checksummed JSON object to a private Cloudflare R2 bucket bound as `SYSTEM_BACKUPS`. The PostgreSQL `system_recovery_*` tables contain only operational metadata, job state, counts, hashes, and an R2 object key. They do **not** contain the snapshot payload. R2 is a separate durable storage service and bucket lifecycle from the Supabase/PostgreSQL primary database, so loss or corruption of that database does not also delete the backup object.

For stronger production isolation, create the production bucket in a dedicated Cloudflare account with separate administrators, object versioning, and lifecycle/retention controls. This phase configures staging only and performs no deployment.

## Schedule and retention

The existing server-side Worker cron runs every minute. Only ticks on UTC minute `00` or `30` start a system snapshot, producing the required browser-independent 30-minute cadence. A partial unique index allows only one `RUNNING` backup job.

Retention classification is:

* every 30-minute recovery point for 24 hours;
* one daily point through day seven;
* one weekly point through 93 days;
* pre-restore emergency points retained for 90 days.

The library calculates and tests daily/weekly keep sets and stores tier/expiry metadata. **Destructive object pruning is intentionally deferred** until bucket versioning, legal retention policy, and an isolated staging lifecycle test are approved. Configure an R2 lifecycle only after that approval; do not delete objects solely because primary metadata is missing.

## Protected and excluded data

Protected tables were selected from the actual schema: `teachers`, `accounts`, `students`, `classes`, `enrolments`, `lesson_instances`, `attendance_sessions`, `attendance_records`, plus non-secret fields from `teacher_calendar_connections`. This covers identities, schedules, Regular/Extra/Replacement/Cancelled lessons, substitute assignments, lesson notes, Attendance states/records, platforms, and Calendar preferences.

Account password hashes and salts are required to recover identities. They exist only inside the private server-side R2 payload and are never returned by preview APIs. Full restore deletes `auth_sessions`; restored users must sign in again.

The snapshot explicitly excludes active sessions, activation/reset tokens, OAuth state, Google access/refresh tokens, provider Calendar event mappings, environment variables, database credentials, Cloudflare secrets, and source/infrastructure configuration. Calendar account identity and sync preferences can be reapplied to an existing safe connection, but a completely rebuilt database cannot recreate a connection without forbidden credentials; Teachers must reconnect OAuth after disaster recovery.

## Integrity and manifest

Each object contains a manifest and payload. The manifest records backup ID, creation/completion timestamps, state, schema/application versions, source environment, table counts, SHA-256 payload checksum, retention tier/expiry, storage key, and validation result. R2 custom metadata repeats the backup ID, schema version, and checksum. A point becomes `HEALTHY` only after the object write and validation metadata succeed. Dashboard health is `HEALTHY` only within 45 minutes of a successful validated point, `WARNING` through 90 minutes, then `ATTENTION_REQUIRED`; no point is `UNKNOWN`.

## Restore safety

Main Admin API access requires both effective `role` and `actorRole` to be `MAIN_ADMIN` and rejects Enter Teacher View. Preview exposes only manifests and factual current-versus-backup counts.

Selective restore operates on logical domains. The server validates schema-derived dependencies before it writes anything. Selective restores upsert records and do not delete newer rows. Full restore additionally requires the exact confirmation `RESTORE`, clears restorable tables in reverse dependency order, and restores in parent-first order.

Every restore first creates and verifies an `EMERGENCY` recovery point. Failure or overlap blocks restoration. Restore jobs use explicit phases, and writes use the database adapter's transactional `batch`. Audit rows record the actor, point, scope, times, result, failure, and safety point. Post-restore validation records entity counts. Foreign keys and unique constraints validate references; failures roll back the transactional data batch and produce a failed job rather than success.

After a successful restore, Calendar link rows are marked `PENDING` with `SYSTEM_RESTORE_RECONCILIATION`. No Google events are changed during restore. Calendar reconciliation and substitute Calendar transfer remain separate future work.

## Required staging configuration

1. Create private bucket `brightpath-system-backups-staging` in a non-production account/project.
2. Bind it to the Worker as `SYSTEM_BACKUPS` (already declared in `wrangler.staging.jsonc`).
3. Set `APPLICATION_VERSION` for every release.
4. Apply `drizzle-postgres/0009_system_recovery.sql` manually to staging after reviewing migration history. Never replay prior migrations.
5. Deploy only through the manual staging workflow.
6. Confirm the first two half-hourly points are healthy before testing restore.

## Staging-only disaster drill

Seed isolated Teachers, Students, Classes, Enrolments, lesson instances, Attendance sessions and records. Create a point; record IDs and counts. In a disposable staging database, remove fixture rows, preview the point, perform selective restore with all required domains, and verify counts, foreign keys, attendance relationships, substitute references, and unique constraints. Repeat a full restore only after verifying the emergency snapshot object. Never run the drill against production.

## Failure and performance behavior

Backup failures update metadata and health but do not block classes or Attendance. Restore failure preserves the emergency object, names the failed phase, and is not automatically retried. Snapshot generation uses one bounded query per protected table and one bulk R2 object write—never one remote write per row. Queries do not request table locks; exact impact depends on primary database size and should be measured during the staging drill.

## Interrupted backup repair (November 2026)

Read-only staging investigation confirmed the latest job from 2026-10-23 06:00
UTC remains RUNNING, with no point link. The sole corresponding point from 06:00
is CREATING/PENDING and its R2 key is absent. The 05:30 point is HEALTHY/PASS and
its object exists. R2 list queries returned no staging objects for 8–12 November.
The deployed Cron remains every minute. PostgreSQL logs show rejection by
`system_recovery_jobs_single_running_idx` (48 rejected claims in the sampled
11 November 04:00–12 November 04:00 UTC window); current activity has no blocked or
idle-in-transaction sessions. This is a persisted logical mutex, not an open
PostgreSQL transaction. The adapter commits/rolls back and closes each operation;
R2 is outside those transactions.

The confirmed cause of continuing backup suppression is that RUNNING had no
expiry. A Worker interruption, or a failure persisting error metadata, could
leave that partial-index slot occupied forever; all subsequent claims were
reported as overlap. Point creation also occurred outside failure handling, and
was not atomic with the claim. The historical Cloudflare query returned no
events (its start was clamped to retention); no evidence identifies the initial
23 October interruption as CPU, memory, network, deployment or another cause.
Do not label any of those initiating causes as confirmed.

Backup attempts now have a 30-minute ownership budget, exceeding the documented
15-minute scheduled-invocation wall-time limit. This budget also applies to manual
and pre-restore snapshots: an expired attempt fails closed and cannot authorize a
restore. At the next invocation, expired RUNNING metadata can be failed and replaced
atomically. New claims, point creation and the point/job link commit together.
Legacy unlinked jobs are associated only when exactly one CREATING point in the
same environment falls within that owner's 30-minute creation window; ambiguous
or foreign points are left untouched. Healthy points and R2 objects are never
removed by this repair.

R2 write and readback/checksum validation occur without holding a database
transaction. Ownership is rechecked before R2 and after readback; final HEALTHY
and COMPLETED updates are atomic and conditional on the still-RUNNING owner.
A late superseded invocation cannot publish healthy metadata or change the new
owner. Error transitions are atomic; if their database write also fails, a
structured error is logged and lease expiry permits a later attempt to recover.
Only the known uniqueness conflict is SKIPPED; other acquisition failures reject
and reach scheduled-task error logging. Retention classification failures are
logged separately and do not downgrade a successfully committed valid backup.

The lease repair adds no new migration, but deployment requires the existing
0032 Platform schema prerequisite below. It is not compatible with pre-0032
Staging snapshots until that prerequisite is separately approved and satisfied. No live jobs, points or objects were
changed during investigation; no backup, restore or deployment was triggered.
After an explicitly approved deployment, ordinary Cron will exercise this code;
a green unit/CI run is not evidence that staging backups have resumed.


## Deployment gate: migration 0032 must precede PR320

**Do not deploy PR320 to current pre-0032 Staging.** The abandoned-job repair alone
cannot resume successful snapshots there. `lesson_instances.platform_type` and
`platform_other_name` are protected snapshot/restore fields introduced by
`0032_lesson_platform_override.sql`. The actual checked-in schema through 0031
has neither column. Its protected SELECT fails with PostgreSQL SQLSTATE `42703`
before the R2 write; the repaired lifecycle correctly marks that attempt FAILED.

The chosen repair is a **migration-first dependency**, not a compatibility shim.
Do not remove those columns from PROTECTED_TABLES, synthesize NULLs for missing
columns, use SELECT * as a fallback, or silently drop unsupported restore fields.
Those workarounds can lose explicit lesson Platform overrides and change restore
semantics. No production snapshot/restore projection is changed by this follow-up.

For a future separately authorized release, the required order is:

1. Confirm the target environment and migration history. Review the existing 0032
   file and its pending predecessor state; never replay already-applied history.
2. Obtain explicit approval for applying the existing 0032 migration in Staging.
   Apply it through the approved migration process as a separate operation before
   deploying PR320. Approval must cover the exact pending set: if a runner also
   selects 0033 or other pending files, do not execute it under 0032-only approval. No live migration command is executed by this PR or its CI jobs; schema DDL
   replay is confined to disposable test databases.
3. Verify both lesson columns and the validated `lesson_instances_platform_check`
   constraint. Verify 0032 completed, including its booking-request column and
   constraint; a partially applied 0032 is not an acceptable release state.
4. Only after that schema gate passes may PR320 deployment be separately approved.
   Let ordinary Cron run afterward; confirm a new HEALTHY/PASS point and matching
   independently readable R2 object. Do not claim resumed backups from CI alone.

0032 is additive: existing lesson rows receive NULL overrides, meaning inherit the
Weekly Slot/Class Platform; it does not backfill or rewrite existing lessons. Its
constraints validate the inherited/explicit Platform representation. A pending
migration is a release prerequisite, not permission to execute it.

`tests/system-backup-schema-compatibility.test.mjs` reconstructs actual checked-in
PostgreSQL DDL through 0031 in disposable PGlite, independently of PROTECTED_TABLES,
and uses the real PostgresD1Database transaction adapter. It reproduces missing
columns and FAILED/no-object outcomes, then verifies recovery with the existing
0032 DDL only inside that disposable fixture. Post-0032 snapshots retain all
protected fields; both selective and full restore tests verify explicit overrides,
inherited NULLs, Attendance/Notes, safety snapshots and the respective treatment
of records created after the recovery point. No live Staging query, backup,
restore or migration is performed by these tests.
