# Permanent Remove journal supersession

Base: `18206774f6a76a0fa2d67a73df007b0804486914`.

The old status helper reads only its own receipt. A missing old receipt stays
UNCONFIRMED even when another operation has subsequently removed the selection.
The browser only polls that old operation, so its pending notice cannot retire.
This is the source-level notice limitation; it does not establish why the original
Staging removal was unconfirmed, or prove a particular real batch was deleted.

## Change

`student_removal_supersession_status` is an authenticated SELECT-only lookup.
It never writes a fence, submits/removes students, resumes work, or changes
receipts, audits, Recovery or permissions. A different durable completed receipt
must belong to the same actor account and contain every unresolved identity.
Partial overlap, another account, incomplete receipts, read errors and an older
receipt do not supersede anything. One covering receipt is required; partial
receipts are not combined into a guessed result. Additional identities in the
new receipt are not disclosed.

Ordering uses the old receipt's server creation timestamp when present; otherwise
it conservatively uses the retained journal start/earliest verification timestamp.
An old legacy journal with neither timestamp nor receipt remains pending. A newly
observed check time cannot prove a receipt predates or follows the original request;
no missing-time fallback treats a historical deletion as newer.

The client checks the response account, original operation, distinct completed
operation, complete identity coverage and receipt timestamp. Before retiring
active polling, it archives the original journal, including original UNCONFIRMED
results, names and verification attempts, under the account-qualified
`brightpath:student-removal-diagnosis-v1` storage namespace. Storage failure keeps
verification active. Supersession is local metadata, not old-operation success.
The UI shows a separate superseded explanation, excludes superseded entries from
pending/failure counts, and does not invoke deletion-success list mutations.
Reload retains diagnosis without restarting old polling. Account/scope and stale
response guards remain. Reconciliation performs no deletion or retry submission.

## Validation and boundaries

Behavior tests use isolated SQLite/PGlite receipt fixtures, mock transport and
actual TSX component handlers. They cover exact coverage, partial overlap, different
account, failed/unknown newer outcomes, mismatched/duplicate identities, older or
missing ordering evidence, Main Admin/Teacher own receipts, original ownership,
read-only SQL with receiptVersion=1, storage failure, 25 separate identities sharing
one name, stopped background polling and reload/diagnostic preservation.

Validation results are recorded in the PR/Notion after the final checks; local
results and CI are separate from Staging deployment and real QA. No real student,
Zoom or Calendar write, migration, merge or deployment was performed. This feature
requires source deployment before real QA; no Staging verification is claimed.

## Evidence required for a real old journal

A newer server-owned completed Permanent Remove receipt must identify a distinct
operation, the exact same actor account, a creation time after the retained original
anchor, and coverage of all unresolved identities. These must be checked privately
by stable identity, never by names, roster emptiness, missing student rows,
presentStudentIds or a UI success message. The old journal must remain retained;
its original receipt/outcome is not rewritten. If coverage, identity, ordering or
receipt availability cannot be established, the old verification remains pending.

For the original operation previously investigated, no new covering receipt was
provided in this task. It is not declared successful, failed or superseded here.

Final local validation: Node 24.19.0/npm 11.9.0; focused 20/20, prior wider
removal regressions 48/48; verified build and complete tests 1314/1314,
zero failed/cancelled/skipped. Lint: zero errors, two existing warnings.
Diff check and changed-file conflict scan passed. New PR CI is pending at commit;
this feature has not been deployed or verified against real Staging data.
