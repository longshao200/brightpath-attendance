# Read-only diagnosis of the original staging operation

Do not resubmit deletion, use Retry, restore, migrate, or deploy to collect evidence.
The screenshot is 25 pending, not proof of deletion or rollback. The user supplied
operation ID 90836dd7-5ed2-46ed-b38e-5fde9fba9d6e and a status503/schema-not-ready/
UNCONFIRMED at 2026-10-13 13:06:37 MYT (05:06:37 UTC), total408ms/auth218ms.
No complete authenticated trace, underlying Worker exception or database evidence
has been supplied to this environment. Its current runtime has no Cloudflare secret,
provider identity or Staging account session. GitHub deployment logs are available;
they are NOT Worker request logs.

## Browser: existing journal and Network records

In the affected signed-in browser, read Application → Local Storage → the key
`brightpath:student-bulk-operation-v2:<account>` (also inspect Session Storage and
legacy `brightpath:pending-student-removal` if needed). Preserve the original journal
privately. Do not edit/delete it. Share only operation IDs, mode, scope, receipt
version, state, selection count, counts per outcome, and verificationAttempts.
Do not share account/session cookies, names, full UUID lists, phone numbers or
complete Recovery snapshots. New code keeps the last 32 attempts per operation:
action, operationId, timestamp, HTTP status, code, outcome and duration. Old #217
journals have no such attempt trail; that absence is not proof that no request ran.

Inspect existing Network requests to `/api/app`: original
`bulk_permanent_remove_students`, then `student_removal_status`. Compare operationId
and exact sorted selected identities privately. Record UTC timestamps, HTTP status,
code, outcome, duration, cf-ray, cancellation and JSON parse/network errors. Export
only sanitized request/response metadata. The original request response alone is
not the authoritative deletion result. A missing browser response is not rollback.

For a deliberately read-only status request, an already-authenticated administrator
may use the SAME operationId and studentIds, `action: student_removal_status`,
`compact: true`, and **omit receiptVersion**. Do not add `receiptVersion: 1`: that
existing protocol can write a missing-operation fence. Never use the deletion
action to investigate. Legacy/read-only missing receipt remains UNCONFIRMED.
Do not publish browser credentials or the private identity list.

## Cloudflare: historical request logs and deployed version

In the account's Workers dashboard select `brightpath-attendance-staging`, logs for
2026-10-13 04:53–05:10 UTC (12:53–13:10 MYT), and operation ID / cf-ray. Inspect
exception/outcome, HTTP status, wall/CPU time and whether the invocation was cut
short. Existing tags: `brightpath_student_removal_failure`,
`brightpath_student_removal_timing`, `brightpath_operation_timing`. #217's generic
timing log has no operation ID; correlation may require invocation/cf-ray. New
`brightpath_student_removal_status` / `_status_error` logs have operation ID,
HTTP/code/outcome and duration, without Student identities or names. They will
only exist after a separately authorized future deployment; this fix is NOT deployed.

For the supplied operation at05:06:37 UTC specifically, provide the underlying
database exception's SQLSTATE/error category and failed stage (connect / BEGIN /
SET LOCAL / receipt SELECT / COMMIT), plus invocation/cf-ray and Worker version.
Sanitize hosts, connection strings, credentials, names and Student identities.
#217's catch discards that exception, so historical logs may not contain it;
record that absence instead of inventing a missing-table diagnosis. A new code
error label alone also cannot replace actual DB evidence.

Useful restricted read-only results from the SAME Worker origin/role:
current_database/current_user as fingerprints (not raw connection metadata),
current_setting('search_path'), `to_regclass('brightpath.student_removal_operations')`,
`to_regclass('student_removal_operations')` within the adapter's transaction search
path, schema USAGE and table SELECT privilege booleans, and migration0022 journal
hash presence/count. Query migration history only after checking its schema/columns;
compare recorded hash with repository migration0022 hash, not a guessed tag column.
Report deployed/configured Hyperdrive equality and origin-vs-migration DB identity
fingerprint equality. Do not supply credentials. A table found with no SELECT
permission, a different origin, transport failure and a genuinely missing relation
are distinct evidence; none is yet confirmed for this operation.

Compare Worker deployment history with version
`5f0d4c99-420f-47ab-bd03-4af807c356bc` uploaded by workflow #38348136902 at
04:53:25 UTC. That workflow checked out
`b23bb5e57c92d6d2a71359ed2bef3789a0a5a748`. A successful workflow proves that
version was deployed then, not the current live version or each deletion's outcome.
If historical logs have expired, record that gap; live tail cannot recover past
requests. No diagnostic workflow or provider action was triggered here.

## PostgreSQL: restricted read-only inspection

Use the existing authorized Staging read-only connection, not production. Start
`BEGIN READ ONLY; SET LOCAL search_path TO brightpath, public;` and finish ROLLBACK.
Use parameter binding for `$1` = original operation UUID (never string interpolation).
First inspect receipt without names:

```sql
SELECT id, requested_by_account_id, student_count, completed, validated_count,
       created_at, expires_at, snapshot_ms, database_ms
FROM student_removal_operations WHERE id=$1;
```

Check schema's actual columns before querying (information_schema read only).
An absent receipt alone is not proof of rollback; check missing-operation fence:

```sql
SELECT action, entity_id FROM audit_logs
WHERE id=('student-removal-fenced:' || $1);
```

Per-item evidence from the original receipt, without exporting names/snapshot JSON:

```sql
WITH selected AS (
  SELECT jsonb_array_elements_text(CAST(student_ids AS jsonb)) AS student_id
  FROM student_removal_operations WHERE id=$1
)
SELECT md5(sel.student_id) AS identity_fingerprint,
       st.id IS NOT NULL AS original_currently_present,
       EXISTS (SELECT 1 FROM audit_logs a
         WHERE a.id=($1 || ':audit:' || sel.student_id)
           AND a.action='STUDENT_PERMANENT_REMOVE') AS permanent_audit_present,
       s.id IS NOT NULL AS recovery_snapshot_present,
       s.restore_status, s.expires_at
FROM selected sel LEFT JOIN students st ON st.id=sel.student_id
LEFT JOIN recovery_snapshots s ON s.id=($1 || ':' || sel.student_id)
ORDER BY identity_fingerprint;
```

Match fingerprints to the private journal locally. If the receipt is absent, use
the private journal selection as a bound JSON array for the selected CTE. Verify
receipt owner/selection, completed flag, per-item audits/snapshots, restore state
and current originals together. Current absence alone can be unrelated removal;
current presence can mean recovery after successful deletion. Query errors and
missing evidence remain pending. Do not run migrations to investigate missing
schema. Privately retain exact evidence and timestamps; publish only minimal
counts, error codes and operation correlation.
