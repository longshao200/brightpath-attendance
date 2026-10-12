# Permanently Remove an archived Teacher

Base: freshly fetched main `e59687dd5c49ee81d95741129c4d6d899b9adaeb`. Latest Notion Current Requirements were fetched before implementation. This explicit Teacher deletion requirement overrides historical preservation for **permanent Teacher removal only**; Archive/Restore implementation and their preservation contract remain unchanged.

The existing archived-Teacher menu, confirmation dialog and `permanent_delete_teacher` API are reused. Previously the API blocked all history/Class dependencies, checked only legacy relationships, and omitted V2/provider/token dependencies. The new `preview_permanent_delete_teacher` operation supplies factual impact counts and named blockers. Both operations require Main Admin. Deletion requires `confirmed: true` and the current reviewed preview token. Active/pending Teachers must be archived first.

## Confirmation and result

The dialog names the Teacher and explains permanent account/profile removal, loss of their Attendance history/Lesson Notes/personal records and reduced Reports, preservation of Classes/Students/enrolments/other Teachers, mandatory new registration/new identity and no Restore. The Admin reviews counts, resolves any blockers, and explicitly acknowledges irreversible deletion before submitting. Duplicate clicks are locked. Failures retain the dialog, show the server reason/dependencies, and require renewed acknowledgement.

On committed deletion, the current Teacher list/search/selector data, team memberships and affected history projections update immediately; an authoritative refresh follows. A failed refresh never puts the deleted Teacher back in current state. Same-email Add Teacher creates a new ID. Old credentials/sessions and Teacher Restore cannot work. A database trigger also refuses re-inserting a permanently erased ID, including through snapshot/upsert paths.

## Ownership and cleanup

- Delete Teacher profile, all linked Teacher accounts, auth sessions, activation/Admin-reset tokens, account recovery tokens, OAuth states, personal Calendar connection/settings and invitation/reminder delivery tracking. No external emails or provider calls occur in this operation.
- Delete Attendance sessions actually assigned to this Teacher, their records and embedded Lesson Notes. Only legacy NULL actual-Teacher sessions fall back to the lesson's saved Teacher. When another Teacher ran the session, retain that exact session/records/note and its lesson identity.
- Delete exclusive lesson and personal booking records with no retained other-Teacher session, mapping, booking or replacement relationship. Preserve shared historical lessons and remove erased Teacher/substitute references. Remove transition receipts for deleted exclusive lessons.
- Remove the Teacher from saved Class Teaching Teams and slot membership. Preserve Class/slot IDs, enrolments, Student identities and other Teachers' memberships/history. Clear legacy owner/previous-owner references only after assignment safety checks. No other Teacher is selected automatically.
- Preserve shared Class/slot Zoom provider mappings and provider account/resource/host identity. Null only removed account attribution in retained mappings/other Teachers' booking reviews. Remove personal Calendar links only after mapped external events are cleared.
- Delete audits for erased identities/history entities. Keep audits attached to retained shared records, null their actor account and anonymize Teacher/account identity fields; keep correction provenance and other business metadata. Preserve Student creator/history data by nulling only erased account attribution. Retain unrelated recovery records; null their erased actor references. No Teacher recovery snapshot is created.

## Blockers

The preview identifies exact affected Class/slot/lesson/booking/mapping/dependency IDs and human-readable Class/date/time labels. Removal is refused for active FIXED/legacy assignments, legacy/TEAM Classes losing their last active responsible Teacher, active future lessons or bookings, live/uncertain Zoom resources, mapped Calendar events, in-flight/unconfirmed mail, linked administrative accounts, ambiguous legacy history ownership, unreadable shared audit metadata, missing required schema or unsupported incoming foreign keys. Admin must reassign/cancel through the existing reviewed flows, verify external cleanup or resolve the named dependency first. The deletion endpoint never changes provider identity or bypasses a constraint.

The service inspects current SQLite/PostgreSQL catalogue columns and incoming FKs to Teacher/account/session/lesson. Optional PostgreSQL-only token/mail/recovery tables are included when present. Unknown referenced rows block deletion instead of relying on implicit cascades. This is deliberately conservative for external ownership that has not been verified.

## Atomicity and migrations

Prepared, not externally applied:

- SQLite `drizzle/0017_teacher_permanent_removals.sql`.
- PostgreSQL `drizzle-postgres/0021_teacher_permanent_removals.sql`.

Schemas and both journals include an opaque removal receipt (`teacher_id`, operation ID, confirmed archived state, timestamp), with no profile/email/name/password data and deliberately no FK back to the erased Teacher. The same migrations add the no-reinsert identity trigger.

The existing D1/PostgreSQL transactional `batch` is used. No-op primary-key updates lock the Teacher/account and affected Class/slot/lesson/session/record/booking graph, blocking concurrent FK inserts in PostgreSQL; D1 serializes the write batch. A receipt CHECK asserts archived state, reviewed profile/counts and current blockers inside that transaction before cleanup. Any changed dependency, failed CHECK/FK or late cleanup failure rolls back the receipt and every deletion. Concurrent/repeated confirmed requests converge on one receipt and return `alreadyRemoved`. Context values are bound once per SQL statement to stay within D1 binding limits.

## Verification and manual follow-up

Behavior tests run actual preview/delete/Add Teacher/GET/login/Restore handlers on SQLite and embedded PostgreSQL, with real FKs and a mocked invitation sender. Coverage includes shared data/history/report projection, token/settings cleanup, V2/future/provider blockers, unknown FK changes after preview, late rollback, required confirmation/role/status, NULL legacy ownership, protected audit provenance, duplicate/concurrent submissions, same-email new identity and no reinsert. Actual component tests cover archived-only Admin menu, loaded counts/warnings, acknowledgement, blocked/error states, duplicate clicks, immediate Home refresh and selector removal.

No staging/production Teacher is deleted and no real migration/provider operation is performed. Before a reviewed release, review/apply the appropriate migration and verify the archived-only menu/impact display with approved QA fixtures. Confirm external mapping cleanup separately; no external PASS is inferred from mocks.

Existing independent backup objects are not purged or rewritten by this endpoint. Retain removal receipts across recovery: older system snapshots containing erased Teacher IDs are rejected by the identity trigger and fail closed rather than resurrecting accounts. Backup retention/erasure policy and any approved emergency recovery that encounters such receipts require administrator review. Do not clear receipts to bypass permanence. Large real-world dependency graphs and real PostgreSQL lock contention remain manual verification items; failures retain data and report rollback.

Final local validation: 29 new behavior/database/component tests pass; full `npm test` passes all 1,063 tests with zero skipped. Lint passes with six existing warnings; standalone build, whitespace diff and conflict-marker checks pass. SQLite tests execute the migration chain plus existing schema-defined preview fields; PostgreSQL tests execute the migration chain in local PGlite. No external database migration, Teacher deletion, provider request, merge or deployment was performed.
