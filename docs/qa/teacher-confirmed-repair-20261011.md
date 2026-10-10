# Teacher QA confirmed repair — 2026-10-11

## Baseline and evidence

- Repository: `longshao200/brightpath-attendance`.
- Successfully fetched `origin/main` before creating `repair/teacher-qa-confirmed-20261011`.
- Actual base: `be61ad6c100482054550e0f6e19032ea06c7bc33` (merged PR #201).
- Staging URL: https://brightpath-attendance-staging.shaolongho22214.workers.dev/
- **Staging build/SHA: unavailable.** This report does not equate main with the deployed build.
- Read the entire supplied `BrightPath-QA-Report.txt` for run `QA-E2E-20261011-01` and inspected the two identical S-M2 screenshots. Attachment instructions were treated as historical QA context, not a request for another full QA round.
- `qa-continuation-log.md`: unavailable/not found; not claimed read.
- Read Notion Current Requirements, Teacher Checklist and Development Progress. The latest progress defers Calendar repair. This request's approved Zoom Regular Restore rule supersedes older manual-booking-only wording.
- Reviewed merged main history, including shared Teaching Team, auth/enrolment, system-bug/performance fixes and PR #201. No old worktree or connector SHA was used as a substitute for fetching main.
- No staging actions in this repair. Original A observations are user-supplied manual QA; B observations are **用户协助验证** in that report, not new independent observations. Calendar provider/PDF/C-account results remain distinct from local tests.

## Findings and scope

| Item | Main finding / confirmed cause | Repair / local verification | Remaining external status |
| --- | --- | --- | --- |
| A: schema readiness | Teacher submission already writes the booking before any Zoom create, and catches a missing booking Calendar column. Staging rejection does not prove an orphan. However, approval of an existing pending booking can create Zoom before discovering a missing `lesson_instances.calendar_sync_enabled`; no upfront capability check covered both tables. SQLite's `no such column` spelling also escaped the readiness response. | Check both physical columns after authorization, before writes, token/provider calls, approval claims or creation. Preserve `SCHEMA_NOT_READY` and reviewed migrations. Both accounts and Extra/Replacement refuse safely. A simulated post-provider database failure retains the meeting identity and retry verifies/reuses it, creating only one meeting. | **BLOCKED**: actual staging database identity, applied journal and columns have not been inspected. No proven provider orphan or independent provider HTTP evidence. |
| B: Zoom Regular Restore | Class Detail and Zoom drawer suppress Restore; API blanket-bans Zoom before reaching the existing exact-occurrence verification helper. This conflicts with the newly approved Regular rule. | Expose Regular Restore in both views; authorize saved Class team and exact Class/slot. Verify account, meeting, receipt occurrence ID, Malaysia date/start and duration before activation. Reject moved/retired schedules, Replacement conflicts and history. Recheck lifecycle atomically after provider read; repeats/concurrent restores preserve identity and siblings. Zoom Extra/Replacement remain manual new bookings. Meet/Teams/Other restoration is not blanket-banned; Replacement restoration requires its eligible exact original. | **BLOCKED** for deleted/missing Zoom occurrences: the existing single-occurrence recovery API is unavailable. UI/API keep CANCELLED and explain failure. No replacement series, provider write, or fake success is introduced. |
| C: Finalize freshness | Existing Home `post` updates authoritative completion and guards against stale reads, but the actual LiveSession prop calls raw `api`, bypassing it. | Route only `close_session` through the existing mutation handler. Before returning to Class Detail, exact session is CLOSED, occurrence COMPLETED and History populated even while refresh is pending. Old OPEN response cannot win. Other LiveSession calls keep their existing path. | **BLOCKED** for post-deployment staging acceptance. Actual JSX consumer behavior passes locally, including failure and delayed refresh. |
| D: Enrol projection | Current main already projects server-confirmed roster/counts and `studentMemberships`, invalidates old global reads and rejects stale dialog responses. The supplied report also says later fresh Students was correct. | **PASS (local), not reproduced**: current actual Enrol component/projection tests cover Students Classes, selected Class/Student, roster/counts, duplicate submission and stale response. No enrolment production change. | **NOT RUN** anew in staging; do not classify as permanent missing enrolment. |
| E: Calendar | Latest Notion progress defers the Calendar phase; screenshot/pending UI and user-assisted missing-event reports do not establish provider failure for every target or a root cause. | No Calendar sync, OAuth, settings, mapping, credentials or deployment workflow changes. Schema preflight is scoped to safe Zoom booking, not a Calendar sync redesign. | **BLOCKED**: independent event lookup, target Teacher connection/ON/OFF, mapping/task logs and deployed SHA. Pending is not accepted as Synced. |

## Behavioral coverage

Local route tests execute the actual action bodies against disposable SQLite; provider methods/HTTP are fakes. Component tests compile and execute actual JSX, handlers and state hooks, rather than relying solely on source string assertions.

- Account 1/2 × FIXED/TEAM Regular Restore, teammate operation, repeated/concurrent requests, unchanged scheduled teacher, exact mapping and sibling identity.
- Absent/deleted occurrence, wrong occurrence identity, duration mismatch, provider HTTP failure, changed mapping: fail closed, then safe retry after exact identity becomes verifiable.
- Non-team access rejection, foreign Class slot rejection, inactive/moved schedule, Replacement relationship and CLOSED protection. Concurrent completion, OPEN session or Replacement arriving during provider read cannot be overwritten by Restore.
- All four platforms × all three lesson types: actual Class Detail Restore visibility. Actual Zoom drawer blocks duplicates, stays cancelled on API failure and reloads after confirmed success.
- Meet/Teams/Other Extra/Replacement cancel/restore preserve exact source and sibling, do not create Calendar events when disconnected.
- Missing booking/lesson Calendar column across both accounts and both booking types; exact reported 14 Oct 06:00–07:00 Account 1 submission; no booking/lesson write or provider call on schema rejection.
- Partial provider success/database failure preserves auditable booking identity; retry does not create another meeting.
- Actual LiveSession-to-Home Finalize wiring, immediate CLOSED/History projection, sibling preservation, stale reads, refresh errors, failed Finalize and CLOSED correction.
- Current Enrol success/failure, duplicate/stale read and authoritative membership/count projection pass unchanged.
- Existing contract tests were updated only for the approved Restore rule and additional guarded mutation. New runtime tests substantiate that rule.

## Schema/config impact and staging handoff

**No new migration, journal, runner, runtime guard bypass or config dependency.** PR #201's staging workflow remains unchanged: no automatic blocking Calendar schema gate is reintroduced.

Existing reviewed migrations are SQLite `drizzle/0015_calendar_recipients.sql` and PostgreSQL `drizzle-postgres/0019_calendar_recipients.sql`, with their respective journals. They add booking `calendar_sync_enabled` as integer NOT NULL DEFAULT 0; lesson preference exists in earlier migrations. PostgreSQL runner already checks physical definition, migration/hash consistency, recipient index and transition table.

Before retrying A in staging, an administrator should use approved read-only diagnostics to confirm the database is the deployed Worker's origin and examine both physical columns plus migration history. If pending, review/apply the existing approved migration through the authorized staging process; if inconsistent, reconcile the discrepancy deliberately instead of blind replay. **No real migration or database check was executed here.** Do not replace this with a deploy gate or suppress runtime rejection.

For absent Zoom Regular occurrences, the available safe option is to verify the original resource with its owner and retry only if the same occurrence is available. A separate, explicitly approved manual new booking can be considered if provider recovery is impossible. This PR does not silently replace the series/occurrence or alter historical identity.

## Validation and delivery

- Focused runtime set: 113 tests (111 plus two exact reported-slot cases); additional updated contract set: 42 tests.
- Final complete `npm test`: **989/989 PASS**; includes verified build and SQLite/PostgreSQL migration compatibility checks against local fixtures.
- Lint: six pre-existing warnings, no errors.
- Separate `npm run build`: PASS. `git diff --check` and conflict-marker scan: PASS (no findings).
- No real Zoom/Calendar, migration, production, staging mutation, merge or deployment. No QA resources created, changed or deleted by this repair.
- Notion was read but **not updated**: user reported prior automatic approval rejection and instructed not to retry equivalent writes. This document is the handoff content.
- PDF visual/download acceptance and C-account permissions: **BLOCKED / NOT RUN**; neither is presented as a confirmed defect or newly tested PASS.

## Minimum retest after merge and approved deployment

1. Record actual staging build/SHA. On existing T-1 QA fixture, retry the 14 Oct 06:00–07:00 Account 1 Extra once after schema is independently confirmed; verify a single booking/lesson/meeting and scheduled Teacher. Use a separate valid Replacement source for its path. If rejected or result uncertain, inspect identity/status before any retry.
2. On existing T-1 cancelled 19 Oct 06:00–06:30 Regular, open Restore in Class Detail and Zoom Schedule. Success is valid only if the original exact Account/meeting/occurrence/date/time is confirmed available. Missing/deleted target must produce an error and remain CANCELLED. Check 12 Oct sibling and history unchanged. Confirm Zoom Extra/Replacement still lack Restore; preserve approved non-Zoom Restore.
3. On one eligible safe S-M2 and T-2 lesson, Finalize once. Without F5, immediately reopen Class Detail: CLOSED/View History, no Continue Attendance; correct teacher/count/note in History and Reports. A/B shared-session cross-check is **用户协助验证** only after user feedback.
4. D: one safe enrol/remove flow on existing QA students; compare Students Classes, roster and count without F5. No repeated matrix round is needed.
5. E stays in its separately scheduled Calendar phase. Supply target Teacher/date/title, external event count, mapping/task result and deployed SHA before assigning an external PASS. No provider operation is authorized by this document alone.
