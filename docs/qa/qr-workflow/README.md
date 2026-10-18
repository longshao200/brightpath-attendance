# QR images and first-successful-check-in activation — source validation

Issues: [#243](https://github.com/longshao200/brightpath-attendance/issues/243), [#244](https://github.com/longshao200/brightpath-attendance/issues/244).

Baseline fetched before edits: `eac675e4049ff6dffcfbb11f9871d4497ea29673`.
Branch: `feat/qr-download-auto-activation`.

## Requirements and impact

Read the current Project Brain Requirements, Decision Log, QA Evidence, System Connections/Attendance Flow Map, Development Progress and Change Impact/Regression Coverage, plus checked-in `AGENTS.md` and `docs/qa/change-impact-map.md`. The user's consolidated 18 October implementation prompt supersedes conflicting older QR rules. GitHub issues were read live. The open PR/QR branch search found prior picker and unrelated provider/diagnostic work, not an implementation of these two issues. Main includes the existing opaque picker and shared-team/exact-session implementation.

Direct consumers: Class Detail, Teacher Settings, public QR, Start QR, live roster refresh and shared session projections. Historical reports and manual Attendance continue using the same session and record tables. No Zoom/Calendar provider logic, booking mappings or workflows changed. Applicable QA planning families: QR-01–06, STU-01/02/05, CLS-04/05/06, LES-01–05, HIS-01/03/04, RPT-03, DASH-02, RF-01/04. These are coverage references, not staging PASS claims.

## Implementation

- Class Detail links directly to `/qr-download?classId=…`; the back link reopens that Class Detail after the authenticated bootstrap.
- The download list uses every currently persisted, authorized, eligible occurrence for that Class, ordered by date/time/exact ID. It uses the application's existing materialization window; it does not introduce a second recurrence generator or invoke a provider. Every selection is an exact occurrence, including same-day slots, Extras and Replacements.
- Ten rows/page; selections persist in an ID set. Week (Monday–Sunday) and month presets add selections without filtering rows. Page/all/clear and individual controls share the same selection set.
- `/api/qr-download` independently validates Class and every occurrence, caps requests at 200 selections, issues credentials in one transaction, then rechecks current permission, state, revision and cutoff. Any rejected occurrence fails the complete export with an identified error; no replacement or partial ZIP is silently produced.
- The browser renders the server-approved export data into 1200×1500 PNGs (height grows for long Class names), with local QR generation, a four-module quiet zone, class/date/time/type in pixels, safe collision-resistant names, and one PNG or one ZIP download. No PDF or third-party image generator is used by this feature.
- Existing public name selection remains opaque. Its selection value is bound to the credential and exact occurrence, so a selection remains usable when the first POST creates the Session. Public responses expose no Student UUID/number.
- Public GET and invalid/duplicate attempts never activate Attendance. A legitimate new QR Present inserts/reuses `attendance_sessions` and writes `attendance_records` in one `db.batch` transaction. Existing uniqueness constraints remain authoritative. Shared parent/Student/enrolment locks and an exclusive credential lock serialize PostgreSQL activation against changes; D1 batch is transactional. A final database CHECK guard rolls back a newly inserted Session if its first Present cannot commit.
- A successful automatic open records an existing-format `ATTENDANCE_OPENED` audit entry without raw tokens. Manual Start QR uses the same credential and exact Session and does not start/reset the timer. Retargeting an untouched Session revokes its old printable credential and refuses a concurrently committed QR record before deletion/retarget writes.
- The Teacher preference is 5/10/15/20/30 minutes, default 15, saved server-side. Ownership resolves active exact Substitute → active scheduled Teacher → active responsible Class Teacher → earliest active saved team member; absent an owner, the default applies. The downloading/operator Teacher never changes ownership. Duration is read and snapshotted only on first committed QR Present.
- Check-in starts at scheduled start, ends strictly before `min(first_success + snapshotted duration, scheduled end + 15 minutes)`. Before activation only the hard cutoff applies. Malaysia timing reuses the existing cross-midnight lesson window. Public mutation SQL rechecks the database wall clock after lock acquisition.
- Downloads remain allowed strictly before scheduled end + 15 minutes, including after a QR countdown expired. They retain that same expired credential; they cannot renew it. QR expiry does not close/finalize Attendance or mark anyone Absent. Manual records, Lesson Note and Finalize remain available under their existing rules.

## Database and migration review

Additive SQLite `0019_lesson_qr_credentials` and PostgreSQL `0023_lesson_qr_credentials`, with journal entries and both schema models:

- `teachers.qr_expiry_minutes`, constrained to the five supported options.
- `lesson_instances.qr_revision`, a monotonic invalidation counter.
- `lesson_qr_credentials`, one issuance/countdown row per exact occurrence, unique token hash, opaque access code, saved revision/revocation, first successful check-in, duration/deadline snapshot, and a nonnegative transaction lock/assertion counter. It references the existing lesson, not a parallel Attendance model.
- Material lesson changes (including status, date/time, teacher/substitute, slot and Replacement source) increment the revision even if later changed back. Class archive/status changes revoke issuance. Rotation preserves an existing timer/deadline. Deleting an occurrence cascades only its credential.
- Legacy Session QR URLs/deadlines are backfilled without changing Sessions, records or Notes. Already-issued legacy expiry is never extended or revived; an existing first QR check-in also caps the backfilled deadline at the default 15-minute duration.
- PostgreSQL uses the private `brightpath` schema, explicit trigger search paths, RLS, and no public/anonymous grants for credentials.
- `postgres-d1-adapter` translates only explicit QR lock/clock markers to `FOR SHARE` / `clock_timestamp()`; existing transaction and timezone handling remain intact.

Migrations were exercised only against disposable in-memory SQLite/PGlite fixtures. No staging/production migration was run. Review and apply the appropriate migration through the existing approved process before deploying code. Printable credentials are ephemeral operational state, outside the existing system-recovery allowlist; a full recovery that removes them requires reissuance, rather than reviving old images.

## Validation record

See `validation.json` for final command results and `changed-files.txt` for the exact file list. Local browser artifacts are in `/tmp/brightpath-qr-artifacts` for this workspace.

`npm run test:qr:browser` mounts the actual download component using synthetic API fixtures and checks pagination, inherited Class/back link, presets, manual add/remove, cross-page state, selection counts, one download per batch, error identification and 390/820/1440px layouts. It renders actual PNG bytes and ZIP entries, OCRs visible labels and decodes the QR at full and half resolution. Browser QA requires local Chromium and Tesseract; it is a separate script from the Node unit suite.

All SQL fixtures, Students, attendance and provider calls are isolated/synthetic. Embedded PostgreSQL exercises the production SQL dialect and transactional batches; it is not a live multi-connection staging database or provider test. Physical print/camera scanning and real A/B teacher sessions remain separate staging QA.

## Next gate

Review the Draft PR, inspect CI, separately authorize staging migration/deployment, then verify real QR scanning, printed images, concurrent Students, Teacher A/B/Main Admin, exact Substitute, Regular/Replacement/Extra/multiple slots, timer boundaries, Manual/Note/Finalize, History/Reports and unchanged Calendar/Zoom behavior on the deployed SHA. Production release requires user approval. No merge or deployment was performed in this task.
