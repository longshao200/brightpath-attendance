# Zoom Replacement occurrence PATCH handoff

Baseline: `0b39c521a5a96a4ca14f62dba66092d7b1dbe470` (`origin/main`, independently fetched).
Branch: `fix/zoom-replacement-occurrence`.
Requirement: user request and Current Requirements' 2026-10-19 Replacement rule.

## Source behavior

Teacher submission stays PENDING without Zoom writes. Same-account approval now
uses the existing durable occurrence PATCH state machine even when the broader
`ZOOM_LIFECYCLE_V3` rollout flag is absent. It verifies the provider result before
atomically marking the Regular REPLACED and publishing its linked Replacement.
Cancellation uses that saved receipt to PATCH the current exact occurrence back,
then cancels the Replacement and reactivates its original Regular.

The PATCH body contains only start time and duration. Parent ID, Join URL,
passcode, recurrence and siblings are preserved. Occurrence ID rotation and lost
responses retain the existing reconciliation checks. No new schema or migration.

Cross-account creation/cleanup retains its frozen account and receipt on retries.
Legacy same-account operations already in progress, or restored one-offs without
an occurrence receipt, remain blocked for reconciliation rather than creating a
second meeting. This change does not backfill or mutate those operations.

Saved receipts also supply meeting/link projections without the rollout flag.
Existing commit notifications refresh Class Detail, Zoom Schedule and Timetable;
regressions exercise actual publication to the saved class team. Calendar sync,
Attendance/Notes and slot mappings retain their existing contracts. Completion
notices no longer claim a new meeting was created.

## Validation and remaining gate

Automated regression families: LES, ZM, RF-01, RF-04, TIM-01; conditional CAL,
QR-01 and HIS-03 protected by the existing full suite. Tests use isolated SQLite /
PGlite and mocked Zoom, not a deployed service.

Before any release, ChatGPT Work should validate on an explicitly authorized
staging SHA: Teacher Submit causes no Zoom mutation; Main Admin approval moves
only the selected occurrence with unchanged ID/link/passcode; linked Regular and
Replacement statuses appear immediately across all three views; cancellation
PATCHes the same occurrence back; siblings and other accounts stay unchanged.
Record environment, deployed SHA, roles, time, exact provider IDs, observed vs
expected behavior and evidence. Exercise rejected/uncertain PATCH and duplicate
approval/cancellation without duplicate meetings or false local success.

Staging/provider QA: NOT RUN. Deployment, migration, merge and production writes:
NOT RUN. Next gate: review Draft PR and authorize staging validation separately.

Focused validation: 160/160 PASS across the lifecycle/imported/cross-account,
projection performance, account/identity, evening booking/schema and relationship
regression groups, including the component runtime checks. Separate `npm run build`: PASS. Lint: PASS (zero errors; two
existing unused-variable warnings in app/page.tsx and components/zoom-import.tsx).
Diff whitespace and conflict-marker checks: PASS.

The first complete run exposed 12 outdated fixture expectations (new-meeting
creation, sparse provider identity/actor fixtures, receipt query count). Those
fixtures were updated to exercise the new contract; final full-suite result is
recorded in the PR and QA evidence register. The initial environment lacked the
SQLite CLI; the test-only binary was extracted under /tmp for the full run. Local
worker tests run with network permissions and a 180-second timeout per test file.

Final full suite: 1,879/1,879 PASS, zero failures/skips, using
`PATH=/tmp/brightpath-tools/usr/bin:$PATH npm test -- --test-concurrency=4 --test-timeout=180000`.
The build and component/lint checks were repeated after the completion-notice edit.
