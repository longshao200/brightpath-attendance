# Zoom Regular Soft Cancel / Restore handoff

Baseline: latest fetched main `96de8dd51df7926868fe48694413dd664c188ccf`
(includes the independently merged Replacement PR #249).
Branch: `fix/zoom-regular-soft-cancel`.
Authority: current user request and Current Requirements' Soft Cancel rule.

## Behavior and boundaries

Regular Cancel captures the exact account/host/meeting/occurrence/link and
schedule with read-only Zoom GETs, then publishes CANCELLED plus a durable Soft
Cancel receipt. It does not DELETE, PATCH or CREATE a Zoom meeting. Restore
checks that saved identity and schedule, then reactivates the same Regular ID
without a provider mutation. Passcode, Join Link, siblings, history and stable
Weekly Slots remain unchanged. A failed/ambiguous provider verification leaves
the lesson unchanged and retryable; failed Soft Restore never falls back to POST.

The existing series lock, snapshot/permission/Attendance guards and atomic
publication protect both paths, including concurrent clicks and response loss.
A changed platform/class/slot cannot bypass the Soft Restore receipt through
ordinary non-Zoom restoration. Ongoing lessons without Attendance can undo Soft
Cancel until their end; historical/started Attendance remains protected.

Same-account Replacement remains separate: Teacher PENDING has no Zoom write;
Admin approval PATCHes the exact source occurrence; cancelling Replacement
PATCHes it back. Cross-account behavior and Class Archive/Restore are unchanged.

Older cancelled lessons without a Soft Cancel receipt retain the existing safe
recovery path, including verified fresh one-offs where the old occurrence was
deleted. Both rollout-flag states are covered. A verified older one-off can then
Soft Cancel/Restore under its same recovered identity. No legacy deletion is
presented as proof that the original occurrence is available; no data backfill.
Historical recovery tests now explicitly seed the former provider-deleted state
rather than using today's Cancel API to manufacture it.

## Views, conflicts and Calendar

Soft-cancelled rows are hidden from active Class Detail; Show cancelled lessons
retains access to their history/Restore. Zoom Schedule and Timetable retain their
CANCELLED visibility filters. Confirmation and completion text warns that the
actual Zoom meeting remains scheduled and joinable.

Current Z1–Z3 repair: Soft Cancel releases only the exact BrightPath occurrence
from booking occupancy. Other real BrightPath reservations remain conflicts;
the external Zoom meeting stays unchanged. See [repair evidence](../zoom-z1-z3/README.md). Schedule reads remain
batched and do not call Zoom. Immediate local projections and existing commit
notifications refresh Class Detail, Zoom Schedule and Timetable without reload.

Existing owned Google event cleanup and deferred restore sync remain in use,
with failure feedback. No Google ownership, Attendance, Note or QR identity,
permission policy, schema, migration or deployment configuration is changed.

## Verification and release gate

QA families: LES/ZM, TIM-01, RF-01/RF-04; conditional CAL-03, QR-01 and HIS-03.
Automated tests use isolated SQLite/PGlite and mocked Zoom. Historical recovery
regression group: 245/245 PASS. Full/build/focused results are recorded in the PR.

Real staging and Zoom/Google provider QA: NOT RUN. No migration, merge,
deployment or production modification performed by this task. Notion writeback
remains pending after the earlier automatic approval rejection; evidence stays
in the repository and PR.

After review and separate staging authorization, ChatGPT Work should record the
deployed SHA, roles, timestamps, exact account/meeting/occurrence/link and evidence
for: Teacher/Admin Soft Cancel and Restore; unchanged passcode and siblings;
active-view hiding and Restore access; released exact BrightPath slot and retained sibling/real booking conflicts;
read-only failure handling; concurrent/repeated requests; legacy deleted
occurrence recovery; independent Replacement PATCH/back; Calendar cleanup/sync;
and immediate refresh in another authorized Teacher client. Local test success
is not real provider QA or release approval.

Final local results: full suite 1,908/1,908 PASS (zero failures/skips), including
29 new Soft Cancel cases; historical recovery group 245/245 PASS; final UI/view
and Calendar checks 64/64 PASS. Separate build PASS. Lint PASS with zero errors
and the two existing unused-variable warnings in app/page.tsx and
components/zoom-import.tsx. Whitespace/conflict-marker checks PASS.

Full command:
`PATH=/tmp/brightpath-tools/usr/bin:$PATH npm test -- --test-concurrency=4 --test-timeout=180000`.
SQLite CLI is a test-only binary under /tmp; no production database was used.
Source changes are limited to the app lifecycle/schedule routes, shared Zoom
lifecycle and receipt projections, Class Detail and Zoom Schedule. Test changes
make historical deletion setup explicit and retain all previous recovery guards.
