# Shared Class operations (9 October 2026)

Current contract: [Notion implementation handoff](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8), read before implementation. Baseline: freshly fetched `origin/main` at `a48b8ee9d47470481bf8c48b851d503f930a0d51`. This supersedes older Substitute and Take Lesson instructions; it does not replace Zoom Import or Class Archive/Restore workflows.

## Access and attribution

Main Admin, the legacy Class owner, and the saved Class Teaching Team can see and operate the same occurrences. FIXED retains its scheduled teacher; TEAM Regular is shared without a claim step. Opening QR, continuing Attendance, saving notes and retrying Calendar do not reassign an occurrence. Attendance snapshots remain the statistical attribution source, while audits record the operator. Exact occurrence sessions remain unique; ended lessons and OPEN/CLOSED history retain their existing protections.

Substitute controls, dedicated views, badges, assignment endpoints and Calendar transfer have been retired. Historical substitute fields, Attendance, teacher snapshots, audit records and provider identities remain stored. An old assignment alone no longer grants Class access. Future eligible assignments remain visible to the saved team and are reconciled to the current Calendar ownership rule. Completed, past, OPEN and CLOSED rows are excluded from this policy transition. The maintenance step that moved old Substitute lessons to this rule was removed on 2026-12-31, when no upcoming lesson had a Substitute. Its receipt table (`lesson_calendar_policy_transitions`) stays but is no longer written. Failed owned-event cleanup still keeps its mapping.

Extra and Replacement require an explicit ACTIVE saved team member, including when choosing yourself. The operator may select another member. All platforms enforce this on the server; Zoom bookings still use the existing account, overlap/capacity and request-key checks. Replacement retains the exact source occurrence and slot; concurrent creation cannot bypass its existing live relationship constraint. Multiple distinct Extra/Replacement lessons remain allowed.

## Change and cancel

There is no Extra/Replacement pencil or automatic reschedule. Cancel the exact lesson, then manually Add Schedule. Regular offers Cancel or Replacement. Non-Zoom Replacement cancellation restores only its eligible exact original. Zoom cancellation does not claim that a deleted occurrence has been restored; rebook manually in Zoom Schedule. Provider failure retains an ACTIVE retryable lesson and does not report successful cancellation. Shared mutation notifications reload Dashboard, Class Detail, Timetable and Zoom Schedule.

Existing reschedule drafts are recovery evidence only: no automatic prefill, cancellation or submission. The UI checks the exact lesson and booking's persisted cancellation receipts before permitting a new independent booking. Uncertain/malformed evidence is retained rather than silently discarded. Historical pending bookings requiring attention remain visible through the existing booking workflow.

## Calendar reconciliation

FIXED Regular and Extra/Replacement target the scheduled teacher. TEAM Regular targets each ACTIVE saved team member who enabled Teacher sync and has a usable connection. Teacher, Class (Regular), and lesson switches remain independent. An operator retry never redirects events to their own account. OFF, Not Connected, Pending, Partial Failed and Synced are distinct; ON alone cannot mean Synced.

Links are unique per lesson/provider/teacher/calendar. Deterministic event identities and persisted mappings make retries idempotent; partial TEAM retry preserves successful recipients. Retired teacher/calendar mappings are deleted only with the stored system-owned identity. Failed cleanup remains visible and retryable, including after a switch is turned OFF. Class team/teacher/calendar changes reconcile owned events; healthy identities are retained. No provider event discovery or broad series deletion is introduced.

## Migration dependency (prepared, not applied)

- SQLite: `drizzle/0015_calendar_recipients.sql` and journal entry.
- PostgreSQL: `drizzle-postgres/0019_calendar_recipients.sql` and journal entry.
- Both add recipient uniqueness and a policy-transition receipt table, preserving old event rows and substitute fields; Zoom booking Calendar intent is added with default OFF. SQLite also adds the previously PostgreSQL-only Teacher sync preference default.
- Schema and existing migration journal must be inspected before any separately authorized rollout. Do not replay the historical PostgreSQL chain into an existing deployment. This work executes migrations only against isolated local SQLite and embedded PostgreSQL test fixtures, never staging.
- Runtime requires the new schema before enabling this application version. The embedded PostgreSQL fixture reconstructs documented legacy prerequisites locally; it is not a staging migration plan.

## Validation and remaining staging work

Behavior suites execute real route SQL and actual components with fake provider/network boundaries. They cover shared FIXED/TEAM operations, unauthorized access, explicit selection, duplicate creation and concurrent QR, historical snapshots, exact Replacement/cancellation, legacy draft evidence, recipient switches/connections, partial retry, owned cleanup and preservation of healthy mappings. Old tests requiring retired Substitute/claim/reschedule behavior were replaced; Import, recurring Archive/Restore, capacity and attendance integrity regression suites remain.

No live provider, migration, deployment or merge is performed here. After a separately approved migration/deployment, perform one combined staging round with Teacher A/B and an unrelated Teacher: shared Class visibility and QR/Attendance/Note, manual Cancel/rebooking, mutation refresh in every view, historical attribution, future legacy transition, and real multi-recipient Calendar ON/OFF/connection/partial-failure retry. Confirm persisted teacher/calendar/event IDs and no duplicate events. Real OAuth/token availability, provider responses, maintenance execution and browser interaction against staging remain unverified locally.
