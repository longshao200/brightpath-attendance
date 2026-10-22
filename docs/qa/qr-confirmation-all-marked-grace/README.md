# Download QR modal and ALL MARKED +5 minutes

Baseline `origin/main`: `d8bdff0988f6d17e266026ee5691722e37fa11ae`, fetched before branch creation. Branch: `feat/qr-modal-all-marked-grace`. Existing feature/repair branches untouched. Draft PR only; no merge/deploy or remote migration.

## Contract and impact

Download QR replaces only its future Start `window.confirm` with the existing BrightPath `AlertDialog` components. It shows the exact selected lesson's Malaysia date, time and type, with Cancel and Confirm & Start QR. Cancel/Escape sends no request. Today's Start stays direct. Pending state locks duplicate confirmation and prevents closing during submission; errors remain in the modal. Existing export/selection, next 30 lessons, 10/page, permissions and activation APIs stay unchanged.

ALL MARKED means every active enrolled/active Student has PRESENT or ABSENT, regardless of Teacher/QR source. The shared finalization transaction now sets nullable `attendance_sessions.all_marked_at` only once after qualifying marks. That same transaction keeps the session OPEN until the earliest of the existing authoritative expiry/hard cutoff or all_marked_at +5 minutes. The database clock is read after session locks; PostgreSQL translates the one new portable five-minute expression to an interval. QR first-success timestamps, policy snapshots and deadlines are not rewritten. Manual Close Session & Finalize remains immediate.

Cron includes elapsed ALL MARKED markers before the original QR expiry. The shared guard rechecks current active roster, occurrence schedule/status and existing permissions before closure. If a newly active Pending enrolment appears, ALL MARKED alone cannot close; original expiry still converts remaining Pending to Absent normally. Requalifying does not reset the stored marker. Inactive students and empty rosters do not falsely start the grace. Transaction failure rolls back marks and marker together.

Two additive nullable-column SQLite/Postgres migrations are authored, tested locally only, and never backfill historical Sessions. Existing session/occurrence identity, Notes, Class Detail, History, Report calculations, teacher completion, Regular/Extra/Replacement and Substitute rules are preserved. No provider calls or changes to Zoom, Google Calendar, Weekly Slots or imports.

Direct consumers: Download QR confirmation; shared Teacher/QR finalization; existing expiry cron; PostgreSQL SQL adapter. Conditional regression consumers: live updates, Class Detail OPEN/CLOSED, Attendance History, Notes and Reports. Relevant current Notion Requirements/Decision Log/QA evidence were consulted. The latest ALL MARKED correction supersedes immediate automatic completion; earlier authoritative expiry still wins.

QA IDs: QR-01–06, HIS-01/03, RPT-03, RF-01/04. Source tests do not establish staging PASS.

## Validation

- Focused mixed/QR/manual finalization and cross-user/report regression run: 59/59 PASS.
- Final grace/cutoff/rollback + recovery fixture checks: 21/21 PASS (16 grace cases plus five recovery cases).
- Synthetic Chromium actual Download QR: PASS for today direct, future in-app date/time/type confirmation, Cancel/Escape without POST, duplicate Confirm once, OPEN state, permission-based buttons, three pages of ten, persistent selection, and inline modal error. Evidence: `browser-evidence.json`; script `scripts/test-qr-future-start-browser.mjs`.
- Lint: PASS, zero errors, two pre-existing warnings in app/page.tsx and components/zoom-import.tsx.
- Initial full-suite attempt exposed a positional test INSERT incompatible with an added nullable column; fixture changed to explicit columns and recovery rerun PASS. Final verification:
  - Full `npm test` (local sqlite3 on PATH): **2,205/2,205 PASS**, zero failures/skips.
  - Separate final `npm run build`: **PASS**.
  - Final `npm run lint`: **PASS**, zero errors, the two existing warnings noted above.
  - `git diff --check` and staged diff check: **PASS**.
  - Conflict-marker scan across all 22 affected files: **zero matches**.
  - QR name/selection privacy regression: **8/8 PASS**, updated to preserve removed-student denial during OPEN grace rather than expecting immediate closure.
  - Initial full runs were superseded after updating the positional INSERT fixture and the remaining old immediate-close assertion. Final complete run above passed; no failures are being treated as PASS.

## Staging QA — NOT RUN

After review/CI and separately approved migration/deployment, bind every result to environment, deployed SHA, real role, MYT timestamp, steps, expected/observed and evidence. Hand off to ChatGPT Work:

1. Real Teacher/Main Admin: Download QR next 30, 10/page; future Regular/Extra/Replacement modal shows exact date/time/type. Cancel/Escape no Session; today direct. Confirm once opens exact Session; errors stay in modal, repeated clicks create no duplicate. Test mobile/keyboard focus and retained selections/downloads.
2. Mix Teacher PRESENT/ABSENT and QR Present. With Pending remaining, no ALL MARKED marker; existing first-success timer and end+15/early activation bounds remain authoritative. On last mark, same Session remains OPEN and marker is stored once.
3. Before five minutes: Teacher can correct P/A, save Notes, and manually Close Session & Finalize immediately. Repeated marks, QR retries, updates and Note saves never restart either timer.
4. Leave browsers closed. At the earlier of five minutes and existing authoritative expiry, cron finalizes once, preserving IDs, QR provenance, Notes and teacher attribution. Verify just before/at boundaries. Include No Time Limit, timed settings, early future activation and overnight/Extra/Replacement actual times.
5. Add/reactivate a Pending enrolment during grace: no false completion from ALL MARKED alone; original expiry still closes with remaining Pending as Absent. Empty/inactive rosters must not arm grace; repeat qualification must not reset it.
6. Verify exact Substitute/outsider denial and existing Class-team operations. Simultaneous last QR/Teacher marks, duplicate requests and rollback must retain one marker/Session and no partial attendance.
7. Confirm Class Detail/live views remain OPEN during grace and refresh CLOSED on manual/automatic finalization across accounts/tabs. History, optional Notes, correction provenance and existing Student/Class/Teacher Report calculations must match authoritative finalized records.
8. Verify Zoom/Calendar mappings and provider behavior remain unchanged; no new provider writes originate from these actions.

Remote migrations, deployment, real-role staging/provider QA and production release are NOT RUN. Next gate: Draft PR review/CI, then separately authorized staging migration/deployment and real QA.

## Affected files

- `app/qr-download/page.tsx`
- `db/schema.postgres.ts`
- `db/schema.ts`
- `docs/qa/qr-confirmation-all-marked-grace/README.md`
- `docs/qa/qr-confirmation-all-marked-grace/browser-evidence.json`
- `drizzle-postgres/0031_attendance_all_marked_grace.sql`
- `drizzle-postgres/meta/_journal.json`
- `drizzle/0026_attendance_all_marked_grace.sql`
- `drizzle/meta/_journal.json`
- `lib/attendance-auto-finalize.ts`
- `lib/attendance-finalization.ts`
- `lib/lesson-qr.ts`
- `lib/postgres-d1-adapter.ts`
- `scripts/test-qr-future-start-browser.mjs`
- `tests/attendance-all-marked-grace.test.mjs`
- `tests/attendance-auto-finalize.test.mjs`
- `tests/attendance-integrity-recovery.test.mjs`
- `tests/calendar-response-repair.test.mjs`
- `tests/qr-names-runtime.test.mjs`
- `tests/staging-migration-runner.test.mjs`
- `tests/support/attendance-integrity-runtime.mjs`
- `tests/teacher-update-api-runtime.test.mjs`
