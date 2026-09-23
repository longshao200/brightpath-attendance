-- BrightPath staging-only application-data reset
-- Target: brightpath-staging / Supabase project xuudvlagbzxigkoyxdpd
-- SAFE DEFAULT: the reset transaction ends with ROLLBACK.
-- Run only in the brightpath-staging Supabase SQL Editor.
-- Never run against production.

-- ============================================================================
-- 1. READ-ONLY PRE-RESET ROW COUNTS
-- Expected: one row per dataset. delete_count is the number the approved reset
-- will remove; preserve_count is the number it will retain. The OPEN subset is
-- informational and is already included in attendance_sessions.
-- ============================================================================
BEGIN TRANSACTION READ ONLY;

SELECT dataset, delete_count, preserve_count
FROM (
  SELECT 1 AS ord, 'attendance_records' AS dataset,
         count(*) AS delete_count, 0::bigint AS preserve_count
    FROM brightpath.attendance_records
  UNION ALL SELECT 2, 'attendance_sessions', count(*), 0 FROM brightpath.attendance_sessions
  UNION ALL SELECT 3, 'attendance_sessions (OPEN subset)', count(*) FILTER (WHERE status = 'OPEN'), 0 FROM brightpath.attendance_sessions
  UNION ALL SELECT 4, 'lesson_instances', count(*), 0 FROM brightpath.lesson_instances
  UNION ALL SELECT 5, 'enrolments', count(*), 0 FROM brightpath.enrolments
  UNION ALL SELECT 6, 'classes', count(*), 0 FROM brightpath.classes
  UNION ALL SELECT 7, 'students', count(*), 0 FROM brightpath.students
  UNION ALL SELECT 8, 'email_deliveries', count(*), 0 FROM brightpath.email_deliveries
  UNION ALL SELECT 9, 'audit_logs', count(*), 0 FROM brightpath.audit_logs
  UNION ALL
    SELECT 10, 'password_reset_tokens',
           count(*) FILTER (WHERE a.role <> 'MAIN_ADMIN'),
           count(*) FILTER (WHERE a.role = 'MAIN_ADMIN')
      FROM brightpath.password_reset_tokens t
      JOIN brightpath.accounts a ON a.id = t.account_id
  UNION ALL
    SELECT 11, 'auth_sessions',
           count(*) FILTER (WHERE a.role <> 'MAIN_ADMIN'),
           count(*) FILTER (WHERE a.role = 'MAIN_ADMIN')
      FROM brightpath.auth_sessions s
      JOIN brightpath.accounts a ON a.id = s.account_id
  UNION ALL
    SELECT 12, 'activation_tokens',
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM brightpath.accounts a
              WHERE a.role = 'MAIN_ADMIN' AND a.teacher_id = t.teacher_id
           )),
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM brightpath.accounts a
              WHERE a.role = 'MAIN_ADMIN' AND a.teacher_id = t.teacher_id
           ))
      FROM brightpath.activation_tokens t
  UNION ALL
    SELECT 13, 'accounts',
           count(*) FILTER (WHERE role <> 'MAIN_ADMIN'),
           count(*) FILTER (WHERE role = 'MAIN_ADMIN')
      FROM brightpath.accounts
  UNION ALL
    SELECT 14, 'teachers',
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM brightpath.accounts a
              WHERE a.role = 'MAIN_ADMIN' AND a.teacher_id = t.id
           )),
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM brightpath.accounts a
              WHERE a.role = 'MAIN_ADMIN' AND a.teacher_id = t.id
           ))
      FROM brightpath.teachers t
) AS counts
ORDER BY ord;

ROLLBACK;

-- ============================================================================
-- 2. MAIN ADMIN PRESERVATION VERIFICATION (READ ONLY)
-- Expected: exactly one row; role=MAIN_ADMIN; status=ACTIVE. teacher_id may be
-- null. auth_session_count and reset_token_count may be zero or greater. No
-- username, email, password material, salts, or token values are selected.
-- ============================================================================
BEGIN TRANSACTION READ ONLY;

SELECT a.id AS account_id,
       a.role,
       a.status,
       a.teacher_id,
       (t.id IS NOT NULL) AS linked_teacher_exists,
       count(DISTINCT s.id) AS auth_session_count,
       count(DISTINCT p.id) AS reset_token_count,
       count(DISTINCT at.id) AS linked_teacher_activation_token_count
  FROM brightpath.accounts a
  LEFT JOIN brightpath.teachers t ON t.id = a.teacher_id
  LEFT JOIN brightpath.auth_sessions s ON s.account_id = a.id
  LEFT JOIN brightpath.password_reset_tokens p ON p.account_id = a.id
  LEFT JOIN brightpath.activation_tokens at ON at.teacher_id = a.teacher_id
 WHERE a.role = 'MAIN_ADMIN'
 GROUP BY a.id, a.role, a.status, a.teacher_id, t.id;

SELECT count(*) AS main_admin_count,
       count(*) FILTER (WHERE status = 'ACTIVE') AS active_main_admin_count,
       count(*) FILTER (
         WHERE teacher_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id
           )
       ) AS valid_linked_teacher_count,
       count(*) FILTER (
         WHERE teacher_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id
           )
       ) AS missing_linked_teacher_count
  FROM brightpath.accounts a
 WHERE role = 'MAIN_ADMIN';

ROLLBACK;

-- Do not continue unless main_admin_count=1, active_main_admin_count=1, and
-- missing_linked_teacher_count=0.

-- ============================================================================
-- 3. FINAL RESET TRANSACTION -- SAFE DEFAULT ROLLBACK
-- Expected before the last statement: every returned remaining_rows value is
-- zero, and the preserved Main Admin summary is 1/1 with no missing teacher.
-- Because the final statement is ROLLBACK, running this exact version persists
-- no deletions. Only after reviewing all results should an authorized operator
-- replace the final ROLLBACK with COMMIT in a separately reviewed run.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtext('brightpath-staging-data-reset')
);

-- Lock the account/teacher rows so the preservation set cannot change during
-- the reset. The assertions abort and roll back on any unexpected admin state.
LOCK TABLE brightpath.accounts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE brightpath.teachers IN SHARE ROW EXCLUSIVE MODE;

DO $safety$
DECLARE
  admin_total integer;
  active_admin_total integer;
  broken_teacher_links integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'ACTIVE')
    INTO admin_total, active_admin_total
    FROM brightpath.accounts
   WHERE role = 'MAIN_ADMIN';

  SELECT count(*)
    INTO broken_teacher_links
    FROM brightpath.accounts a
   WHERE a.role = 'MAIN_ADMIN'
     AND a.teacher_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id
     );

  IF admin_total <> 1 OR active_admin_total <> 1 THEN
    RAISE EXCEPTION
      'Reset refused: expected exactly one active Main Admin, found % total / % active',
      admin_total, active_admin_total;
  END IF;
  IF broken_teacher_links <> 0 THEN
    RAISE EXCEPTION 'Reset refused: Main Admin has a missing Teacher link';
  END IF;
END
$safety$;

CREATE TEMP TABLE reset_preserved_accounts ON COMMIT DROP AS
SELECT id, teacher_id
  FROM brightpath.accounts
 WHERE role = 'MAIN_ADMIN';

CREATE UNIQUE INDEX reset_preserved_accounts_id_idx
  ON reset_preserved_accounts (id);

CREATE TEMP TABLE reset_preserved_teachers ON COMMIT DROP AS
SELECT teacher_id AS id
  FROM reset_preserved_accounts
 WHERE teacher_id IS NOT NULL;

CREATE UNIQUE INDEX reset_preserved_teachers_id_idx
  ON reset_preserved_teachers (id);

CREATE TEMP TABLE reset_disposable_accounts ON COMMIT DROP AS
SELECT id
  FROM brightpath.accounts
 WHERE role <> 'MAIN_ADMIN';

CREATE UNIQUE INDEX reset_disposable_accounts_id_idx
  ON reset_disposable_accounts (id);

CREATE TEMP TABLE reset_disposable_teachers ON COMMIT DROP AS
SELECT t.id
  FROM brightpath.teachers t
 WHERE NOT EXISTS (
   SELECT 1 FROM reset_preserved_teachers p WHERE p.id = t.id
 );

CREATE UNIQUE INDEX reset_disposable_teachers_id_idx
  ON reset_disposable_teachers (id);

-- Dependency-safe child-to-parent deletion order.
DELETE FROM brightpath.attendance_records;
DELETE FROM brightpath.attendance_sessions;
DELETE FROM brightpath.lesson_instances;
DELETE FROM brightpath.enrolments;
DELETE FROM brightpath.classes;
DELETE FROM brightpath.students;
DELETE FROM brightpath.email_deliveries;
DELETE FROM brightpath.audit_logs;

DELETE FROM brightpath.password_reset_tokens t
 WHERE EXISTS (
   SELECT 1 FROM reset_disposable_accounts d WHERE d.id = t.account_id
 );

DELETE FROM brightpath.auth_sessions s
 WHERE EXISTS (
   SELECT 1 FROM reset_disposable_accounts d WHERE d.id = s.account_id
 );

DELETE FROM brightpath.activation_tokens t
 WHERE EXISTS (
   SELECT 1 FROM reset_disposable_teachers d WHERE d.id = t.teacher_id
 );

DELETE FROM brightpath.accounts a
 WHERE EXISTS (
   SELECT 1 FROM reset_disposable_accounts d WHERE d.id = a.id
 );

DELETE FROM brightpath.teachers t
 WHERE EXISTS (
   SELECT 1 FROM reset_disposable_teachers d WHERE d.id = t.id
 );

-- In-transaction verification. Every remaining_rows value must be zero.
SELECT dataset, remaining_rows
FROM (
  SELECT 1 ord, 'attendance_records' dataset, count(*) remaining_rows FROM brightpath.attendance_records
  UNION ALL SELECT 2, 'attendance_sessions', count(*) FROM brightpath.attendance_sessions
  UNION ALL SELECT 3, 'lesson_instances', count(*) FROM brightpath.lesson_instances
  UNION ALL SELECT 4, 'enrolments', count(*) FROM brightpath.enrolments
  UNION ALL SELECT 5, 'classes', count(*) FROM brightpath.classes
  UNION ALL SELECT 6, 'students', count(*) FROM brightpath.students
  UNION ALL SELECT 7, 'email_deliveries', count(*) FROM brightpath.email_deliveries
  UNION ALL SELECT 8, 'audit_logs', count(*) FROM brightpath.audit_logs
  UNION ALL SELECT 9, 'non-admin accounts', count(*) FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN'
  UNION ALL SELECT 10, 'disposable teachers', count(*) FROM brightpath.teachers t
    WHERE NOT EXISTS (SELECT 1 FROM reset_preserved_teachers p WHERE p.id = t.id)
  UNION ALL SELECT 11, 'disposable auth sessions', count(*) FROM brightpath.auth_sessions s
    WHERE NOT EXISTS (SELECT 1 FROM reset_preserved_accounts p WHERE p.id = s.account_id)
  UNION ALL SELECT 12, 'disposable reset tokens', count(*) FROM brightpath.password_reset_tokens p
    WHERE NOT EXISTS (SELECT 1 FROM reset_preserved_accounts a WHERE a.id = p.account_id)
  UNION ALL SELECT 13, 'disposable activation tokens', count(*) FROM brightpath.activation_tokens at
    WHERE NOT EXISTS (SELECT 1 FROM reset_preserved_teachers t WHERE t.id = at.teacher_id)
) AS verification
ORDER BY ord;

SELECT count(*) AS preserved_main_admin_count,
       count(*) FILTER (WHERE status = 'ACTIVE') AS active_main_admin_count,
       count(*) FILTER (
         WHERE teacher_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id
           )
       ) AS missing_linked_teacher_count
  FROM brightpath.accounts a
 WHERE role = 'MAIN_ADMIN';

ROLLBACK;

-- ============================================================================
-- 4. POST-RESET VERIFICATION -- RUN ONLY AFTER AN APPROVED COMMIT
-- Expected: every business/disposable dataset has row_count=0; Main Admin is
-- 1/1; missing_linked_teacher_count=0; orphan_count=0 for every orphan check.
-- The login itself must then be tested through the staging application using
-- the preserved Main Admin credentials; SQL cannot prove password login.
-- ============================================================================
BEGIN TRANSACTION READ ONLY;

SELECT dataset, row_count
FROM (
  SELECT 1 ord, 'attendance_records' dataset, count(*) row_count FROM brightpath.attendance_records
  UNION ALL SELECT 2, 'attendance_sessions', count(*) FROM brightpath.attendance_sessions
  UNION ALL SELECT 3, 'lesson_instances', count(*) FROM brightpath.lesson_instances
  UNION ALL SELECT 4, 'enrolments', count(*) FROM brightpath.enrolments
  UNION ALL SELECT 5, 'classes', count(*) FROM brightpath.classes
  UNION ALL SELECT 6, 'students', count(*) FROM brightpath.students
  UNION ALL SELECT 7, 'email_deliveries', count(*) FROM brightpath.email_deliveries
  UNION ALL SELECT 8, 'audit_logs', count(*) FROM brightpath.audit_logs
  UNION ALL SELECT 9, 'non-admin accounts', count(*) FROM brightpath.accounts WHERE role <> 'MAIN_ADMIN'
  UNION ALL SELECT 10, 'unpreserved teachers', count(*) FROM brightpath.teachers t
    WHERE NOT EXISTS (
      SELECT 1 FROM brightpath.accounts a
       WHERE a.role = 'MAIN_ADMIN' AND a.teacher_id = t.id
    )
) AS counts
ORDER BY ord;

SELECT count(*) AS main_admin_count,
       count(*) FILTER (WHERE status = 'ACTIVE') AS active_main_admin_count,
       count(*) FILTER (
         WHERE teacher_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id
           )
       ) AS missing_linked_teacher_count
  FROM brightpath.accounts a
 WHERE role = 'MAIN_ADMIN';

SELECT relationship, orphan_count
FROM (
  SELECT 'auth_sessions -> accounts' relationship, count(*) orphan_count
    FROM brightpath.auth_sessions s
   WHERE NOT EXISTS (SELECT 1 FROM brightpath.accounts a WHERE a.id = s.account_id)
  UNION ALL
  SELECT 'password_reset_tokens -> accounts', count(*)
    FROM brightpath.password_reset_tokens p
   WHERE NOT EXISTS (SELECT 1 FROM brightpath.accounts a WHERE a.id = p.account_id)
  UNION ALL
  SELECT 'activation_tokens -> teachers', count(*)
    FROM brightpath.activation_tokens at
   WHERE NOT EXISTS (SELECT 1 FROM brightpath.teachers t WHERE t.id = at.teacher_id)
  UNION ALL
  SELECT 'accounts -> teachers', count(*)
    FROM brightpath.accounts a
   WHERE a.teacher_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM brightpath.teachers t WHERE t.id = a.teacher_id)
) AS orphans
ORDER BY relationship;

ROLLBACK;
