# BrightPath staging data reset: dry-run report

**Prepared:** 2026-09-22  
**Status:** **TARGET VERIFIED; EXECUTION BLOCKED — no deletion was executed**

This is a preparation document, not an executable migration. It records the
repository audit and the proposed transaction. It must not be used until a
read-only live-schema audit identifies the database unambiguously as staging,
the counts below are populated, and an authorized reviewer approves them.

## 1. STAGING TARGET VERIFIED

**Verified from the independently supplied staging inventory.**

The repository's staging Worker is `brightpath-attendance-staging`, declares
`ENVIRONMENT=staging` and `BRIGHTPATH_DATABASE=postgres`, and binds
`HYPERDRIVE` to configuration ID
`47275361c2aa4fdfb4a511c87c4e45c5`. The application PostgreSQL schema is
`brightpath`.

The independently verified origin inventory is:

| Property | Verified staging value |
|---|---|
| Hyperdrive name | `brightpath-staging-supabase` |
| Database host | `db.xuudvlagbzxigkoyxdpd.supabase.co` |
| Supabase project | `brightpath-staging` |
| Supabase project ref | `xuudvlagbzxigkoyxdpd` |

These identifiers establish that the configured Hyperdrive origin is the
intended BrightPath staging Supabase project. However,
`STAGING_DATABASE_URL` is not available in the execution environment. The
required immediate pre-delete database fingerprint, counts, and preservation
queries therefore could not be rerun. Consequently no database transaction or
deletion was run; fabricating counts or claiming execution would be unsafe.

Before approval, an operator must record and independently compare all of the
following against the staging inventory (without printing credentials):

```sql
SELECT current_database() AS database_name,
       current_user AS database_user,
       inet_server_addr() AS server_address,
       inet_server_port() AS server_port;
SELECT current_setting('search_path') AS search_path;
```

The operator must also confirm that the connection was obtained from the
staging-only secret/binding, that its host and database equal the approved
staging inventory, and that neither identifier appears in the production
inventory. A name containing “staging” is not sufficient evidence.

## 2. PRODUCTION SAFETY

The supplied Hyperdrive, hostname, project name, and project ref identify the
staging project independently of the production target. The eventual reset
must still use a direct staging connection whose live host/database fingerprint
has been compared with that out-of-band allowlist immediately before deletion; it
must not use an unqualified `DATABASE_URL`, a production Worker binding, or a
manually pasted connection string. All statements explicitly qualify the
`brightpath` schema. No Cloudflare, Hyperdrive, Supabase, Worker, secret, or
application configuration change is proposed.

## 3. TABLES / DATASETS TO CLEAR

The repository PostgreSQL model contains these reset datasets:

| Table | Dataset | Dependency notes |
|---|---|---|
| `attendance_records` | Attendance/history rows | References session, student, and class |
| `attendance_sessions` | Open/closed/void sessions and QR fields | QR hash/access code live on this row; references lesson, class, teacher |
| `lesson_instances` | Explicit regular, replacement, extra, cancelled, and overridden occurrences | Replacement metadata is stored in `type`, `original_occurrence_date`, and `replaces_lesson_id`; the latter is not an FK |
| `enrolments` | Active/inactive enrolment history | References class and student |
| `classes` | Active/removed/archived classes | References current and previous teacher |
| `students` | Active/archived students | References creating account |
| `email_deliveries` | Derived lesson-reminder delivery state | No FK; `occurrence_key` logically refers to an occurrence |
| `audit_logs` | Application audit/history data | Account FK; entity references are logical, not FKs |
| `password_reset_tokens` | Disposable-account reset tokens only | References account |
| `auth_sessions` | Disposable-account login sessions only | References account |
| `activation_tokens` | Disposable-teacher activation state | References teacher |
| `accounts` | Non-`MAIN_ADMIN` accounts | Teacher account references teacher |
| `teachers` | Teachers not required by a preserved Main Admin | Referenced by accounts/classes/lessons/sessions |

There are no separate archived-student, archived-class, QR-session,
replacement-lesson, extra-lesson, or occurrence-override tables in the checked
repository model. They are statuses, columns, or variants of the tables above.

## 4. ROW COUNTS

Live counts are **not available because no staging database credential or
connection is present in the execution environment**. Reporting zero would be
unsafe and misleading. Once the approved staging-only connection is available,
run the following read-only query and paste its result into the approval record:

```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = brightpath, pg_catalog;

SELECT dataset, delete_count, preserve_count
FROM (
  SELECT 1 ord, 'attendance_records' dataset, count(*) delete_count, 0::bigint preserve_count FROM brightpath.attendance_records
  UNION ALL SELECT 2, 'attendance_sessions', count(*), 0 FROM brightpath.attendance_sessions
  UNION ALL SELECT 3, 'attendance_sessions (OPEN subset)', count(*) FILTER (WHERE status = 'OPEN'), 0 FROM brightpath.attendance_sessions
  UNION ALL SELECT 4, 'lesson_instances', count(*), 0 FROM brightpath.lesson_instances
  UNION ALL SELECT 5, 'enrolments', count(*), 0 FROM brightpath.enrolments
  UNION ALL SELECT 6, 'classes', count(*), 0 FROM brightpath.classes
  UNION ALL SELECT 7, 'students', count(*), 0 FROM brightpath.students
  UNION ALL SELECT 8, 'email_deliveries', count(*), 0 FROM brightpath.email_deliveries
  UNION ALL SELECT 9, 'audit_logs', count(*), 0 FROM brightpath.audit_logs
  UNION ALL SELECT 10, 'password_reset_tokens', count(*) FILTER (WHERE account_id IN (SELECT id FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN')), count(*) FILTER (WHERE account_id IN (SELECT id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN')) FROM brightpath.password_reset_tokens
  UNION ALL SELECT 11, 'auth_sessions', count(*) FILTER (WHERE account_id IN (SELECT id FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN')), count(*) FILTER (WHERE account_id IN (SELECT id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN')) FROM brightpath.auth_sessions
  UNION ALL SELECT 12, 'activation_tokens', count(*) FILTER (WHERE teacher_id NOT IN (SELECT teacher_id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN' AND teacher_id IS NOT NULL)), count(*) FILTER (WHERE teacher_id IN (SELECT teacher_id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN' AND teacher_id IS NOT NULL)) FROM brightpath.activation_tokens
  UNION ALL SELECT 13, 'accounts', count(*) FILTER (WHERE role <> 'MAIN_ADMIN'), count(*) FILTER (WHERE role = 'MAIN_ADMIN') FROM brightpath.accounts
  UNION ALL SELECT 14, 'teachers', count(*) FILTER (WHERE id NOT IN (SELECT teacher_id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN' AND teacher_id IS NOT NULL)), count(*) FILTER (WHERE id IN (SELECT teacher_id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN' AND teacher_id IS NOT NULL)) FROM brightpath.teachers
) counts
ORDER BY ord;

ROLLBACK;
```

Also run catalog queries before approval; repository definitions are not proof
of the live schema:

```sql
SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
FROM information_schema.columns c
WHERE c.table_schema = 'brightpath'
ORDER BY c.table_name, c.ordinal_position;

SELECT tc.constraint_name, tc.table_name, kcu.column_name,
       ccu.table_name AS referenced_table, ccu.column_name AS referenced_column
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_schema = tc.constraint_schema
 AND kcu.constraint_name = tc.constraint_name
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_schema = tc.constraint_schema
 AND ccu.constraint_name = tc.constraint_name
WHERE tc.table_schema = 'brightpath' AND tc.constraint_type = 'FOREIGN KEY'
ORDER BY tc.table_name, tc.constraint_name, kcu.ordinal_position;
```

Any unexpected table, FK, trigger, or nonzero preservation anomaly is a new
stop condition requiring revision of this plan.

## 5. MAIN ADMIN PRESERVATION PLAN

Preserve every `accounts` row with `role='MAIN_ADMIN'`, its password material,
status, recovery email, session version, password-reset tokens, and auth
sessions. If such an account unexpectedly has `teacher_id`, preserve that
teacher and its activation tokens as well.

The bootstrap code creates a standalone active `MAIN_ADMIN` account only when
no Main Admin exists; it does not update or repair an existing account, and it
requires credential inputs. Therefore bootstrap is recovery tooling, not a safe
reason to delete the current identity. Approval requires at least one active
Main Admin, exactly one is expected, and its `teacher_id` is expected to be
null:

```sql
SELECT count(*) AS main_admin_count,
       count(*) FILTER (WHERE status = 'ACTIVE') AS active_main_admin_count,
       count(*) FILTER (WHERE teacher_id IS NOT NULL) AS teacher_linked_main_admin_count
FROM brightpath.accounts
WHERE role = 'MAIN_ADMIN';
```

No username, recovery email, token, password hash, salt, or credential value
should appear in an audit report.

## 6. DISPOSABLE TEACHER ACCOUNT PLAN

Delete all non-Main-Admin accounts as disposable staging accounts, regardless
of QA naming. Delete their reset tokens and auth sessions first. Delete all
teachers except a teacher linked to a preserved Main Admin, and delete only the
activation tokens belonging to those disposable teachers. This achieves a
clean baseline without relying on prefixes such as `QA REG`, `QA POSTFIX`,
`QA RECOVERY`, or `QA CURRENT`.

## 7. DEPENDENCY DELETE ORDER

After live FK reconciliation, the proposed order is:

1. `attendance_records`
2. `attendance_sessions` (including every `OPEN` session and its QR fields)
3. `lesson_instances`
4. `enrolments`
5. `classes`
6. `students`
7. `email_deliveries`
8. `audit_logs`
9. disposable-account `password_reset_tokens`
10. disposable-account `auth_sessions`
11. disposable-teacher `activation_tokens`
12. non-Main-Admin `accounts`
13. teachers not linked to a preserved Main Admin

Deleting sessions removes their QR hash/access-code linkage; deleting lesson
instances removes explicit replacement/extra/override data. Child rows precede
parents because repository FKs use `NO ACTION`, not cascading deletes.

## 8. EXACT PROPOSED SQL / COMMANDS

The reviewed, copyable SQL is maintained in
[`docs/staging-data-reset.sql`](./staging-data-reset.sql). That file contains the
read-only pre-counts, preservation verification, safe-default rollback reset,
in-transaction assertions, and post-commit verification as one operator runbook.
It is the canonical final SQL; the shorter transaction below is retained only
as an explanatory outline.

No reset command should be issued until the target, live schema, counts, and
Main Admin assertions have been reviewed. Then connect with a PostgreSQL client
using the approved staging-only secret and execute the following transaction
manually. Do not place the URL on the command line or in shell history.

```sql
BEGIN;
SET LOCAL search_path = brightpath, pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('brightpath-staging-data-reset'));

-- Fail closed unless the expected usable Main Admin state is present.
DO $safety$
DECLARE
  admin_total integer;
  active_admin_total integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'ACTIVE')
    INTO admin_total, active_admin_total
  FROM brightpath.accounts WHERE role = 'MAIN_ADMIN';
  IF admin_total <> 1 OR active_admin_total <> 1 THEN
    RAISE EXCEPTION 'Reset refused: expected exactly one active Main Admin';
  END IF;
END
$safety$;

CREATE TEMP TABLE reset_preserved_accounts ON COMMIT DROP AS
SELECT id, teacher_id FROM brightpath.accounts WHERE role = 'MAIN_ADMIN';
CREATE TEMP TABLE reset_preserved_teachers ON COMMIT DROP AS
SELECT teacher_id AS id FROM reset_preserved_accounts WHERE teacher_id IS NOT NULL;
CREATE TEMP TABLE reset_disposable_accounts ON COMMIT DROP AS
SELECT id FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN';
CREATE TEMP TABLE reset_disposable_teachers ON COMMIT DROP AS
SELECT id FROM brightpath.teachers
WHERE NOT EXISTS (SELECT 1 FROM reset_preserved_teachers p WHERE p.id = teachers.id);

DELETE FROM brightpath.attendance_records;
DELETE FROM brightpath.attendance_sessions;
DELETE FROM brightpath.lesson_instances;
DELETE FROM brightpath.enrolments;
DELETE FROM brightpath.classes;
DELETE FROM brightpath.students;
DELETE FROM brightpath.email_deliveries;
DELETE FROM brightpath.audit_logs;
DELETE FROM brightpath.password_reset_tokens
 WHERE account_id IN (SELECT id FROM reset_disposable_accounts);
DELETE FROM brightpath.auth_sessions
 WHERE account_id IN (SELECT id FROM reset_disposable_accounts);
DELETE FROM brightpath.activation_tokens
 WHERE teacher_id IN (SELECT id FROM reset_disposable_teachers);
DELETE FROM brightpath.accounts
 WHERE id IN (SELECT id FROM reset_disposable_accounts);
DELETE FROM brightpath.teachers
 WHERE id IN (SELECT id FROM reset_disposable_teachers);

-- Run all post-reset verification queries below before choosing COMMIT.
-- COMMIT;  -- type only after verification and explicit approval
ROLLBACK;   -- safe default for rehearsal/dry-run
```

The required operator workflow is: connect without exposing the URL, print the
non-secret target fingerprint, compare it to the approved staging allowlist,
run catalog audit and read-only counts, obtain approval, run the transaction,
inspect verification results, and only then replace the final `ROLLBACK` with
`COMMIT`. The SQL deliberately contains no `TRUNCATE`, `DROP`, DDL, cascade, or
configuration statements.

## 9. TRANSACTION / ROLLBACK PLAN

PostgreSQL transactional deletes and an advisory transaction lock provide a
single atomic reset. Short lock and statement timeouts cause contention to fail
closed. The temporary ID sets freeze preservation decisions for the
transaction. The supplied script defaults to `ROLLBACK`; an operator must
consciously choose `COMMIT` only after in-transaction verification. Take and
validate a staging-only restorable backup immediately before the approved
execution, according to the platform's existing backup procedure; do not alter
backup or Supabase configuration as part of this task.

## 10. POST-RESET VERIFICATION PLAN

Before commit, verify all business datasets are empty, exactly one active Main
Admin remains, no disposable accounts/teachers remain, and no FK violations or
logical orphans exist:

```sql
SELECT 'attendance_records' dataset, count(*) rows FROM brightpath.attendance_records
UNION ALL SELECT 'attendance_sessions', count(*) FROM brightpath.attendance_sessions
UNION ALL SELECT 'lesson_instances', count(*) FROM brightpath.lesson_instances
UNION ALL SELECT 'enrolments', count(*) FROM brightpath.enrolments
UNION ALL SELECT 'classes', count(*) FROM brightpath.classes
UNION ALL SELECT 'students', count(*) FROM brightpath.students
UNION ALL SELECT 'email_deliveries', count(*) FROM brightpath.email_deliveries
UNION ALL SELECT 'audit_logs', count(*) FROM brightpath.audit_logs
UNION ALL SELECT 'non-admin accounts', count(*) FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN'
UNION ALL SELECT 'disposable teachers', count(*) FROM brightpath.teachers WHERE id NOT IN (SELECT teacher_id FROM brightpath.accounts WHERE role='MAIN_ADMIN' AND teacher_id IS NOT NULL);

SELECT count(*) AS main_admin_count,
       count(*) FILTER (WHERE status='ACTIVE') AS active_main_admin_count
FROM brightpath.accounts WHERE role='MAIN_ADMIN';

SELECT conrelid::regclass AS table_name, conname
FROM pg_constraint
WHERE contype='f' AND connamespace='brightpath'::regnamespace
  AND NOT convalidated;
```

After commit, use the normal staging URL to confirm the preserved Main Admin can
log in and sees an empty baseline. Do not expose credentials or use production
for this smoke test. Confirm a new class/student/teacher flow can be started
only if authorized to create post-reset smoke-test data; otherwise stop after
the read-only empty-state/login checks.

## 11. RISKS / BLOCKERS

1. **Resolved:** the independently supplied Hyperdrive origin identifies
   Supabase project `brightpath-staging` (`xuudvlagbzxigkoyxdpd`) at
   `db.xuudvlagbzxigkoyxdpd.supabase.co`.
2. **Blocking:** the execution environment has no `STAGING_DATABASE_URL` (or
   equivalent staging-only database credential), so the mandatory immediate
   target recheck, live row counts, and live FK/catalog comparison cannot run.
3. **Blocking:** the live Main Admin cardinality/status/teacher linkage has not
   been checked.
4. Repository schema may lag the deployed schema; any catalog difference must
   stop execution and update the order/SQL.
5. `replaces_lesson_id`, audit entity IDs, and email occurrence keys are logical
   references rather than FKs. The plan clears their owning datasets entirely
   to prevent dangling state.
6. Concurrent application or reminder writes could race a reset. Execute in an
   approved maintenance window and verify application write isolation without
   changing Worker, cron, or infrastructure configuration in this task.
7. The SQL preserves Main Admin auth sessions and reset tokens intentionally.
   If policy requires invalidating them, that is a separate approved auth
   decision, not part of this reset.

Until blockers 2–3 are resolved and approval is recorded, **do not execute any
delete statement**. Once database access is supplied, restart at the target
fingerprint and read-only count queries; do not skip directly to the deletion
transaction.

## Execution outcome

| Requested result | Outcome |
|---|---|
| Row counts before | Not obtained: no staging database connection is available |
| Row counts after | Not applicable: transaction was not started |
| Preserved records | Planned preservation set is every `MAIN_ADMIN` account, its auth/reset state, and any linked teacher; live set not yet queried |
| Deleted datasets | None |
| Transaction result | Not started; no `BEGIN`, `DELETE`, `COMMIT`, migration, or DDL was issued |
| Post-reset login verification | Not applicable because no reset occurred; no credentials were requested or exposed |
| Production safety | Supplied identifiers confirm the intended staging project; production was not connected to or changed |

This outcome is deliberately incomplete rather than speculative. Supplying the
approved staging connection through the established secret mechanism—not in a
chat message, command argument, repository file, or log—is required to continue.
