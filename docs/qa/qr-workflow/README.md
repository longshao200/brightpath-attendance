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
- The Teacher preference is 5/10/15/20/30 minutes, default 15, saved server-side. Ownership resolves active scheduled Teacher → active responsible Class Teacher → earliest active saved team member; absent an owner, the default applies. The downloading/operator Teacher never changes ownership. Duration is read and snapshotted only on first committed QR Present.
- Check-in starts at scheduled start, ends strictly before `min(first_success + snapshotted duration, scheduled end + 15 minutes)`. Before activation only the hard cutoff applies. Malaysia timing reuses the existing cross-midnight lesson window. Public mutation SQL rechecks the database wall clock after lock acquisition.
- Downloads remain allowed strictly before scheduled end + 15 minutes, including after a QR countdown expired. They retain that same expired credential; they cannot renew it. QR expiry does not close/finalize Attendance or mark anyone Absent. Manual records, Lesson Note and Finalize remain available under their existing rules.

## QR lifecycle (approved unified rules)

One set of rules for every Platform (Zoom, Google Meet, Microsoft Teams, Other) and for Regular and Extra lessons, Weekly Slot and One-Class alike. The credential is the row in `lesson_qr_credentials` plus the lesson's `qr_revision`; a credential is valid while it is not revoked and its revision equals the lesson's.

| Operation | Credential, token, original expiry | Check-in | Download QR | Attendance records |
| --- | --- | --- | --- | --- |
| Soft Cancel | Preserved. `qr_revision` is handed back after the status change | Blocked: every check-in path requires `status='ACTIVE'` | Lesson leaves the list | Untouched |
| Restore | Same credential, same token, same expiry | Allowed again | Lesson is listed again and downloads the same token | Untouched |
| Deactivate QR | Preserved: no rotation, no revision change, no expiry change | Blocked (HTTP 410 on `/api/qr`; Start QR refused) | Blocked until Activate | Kept; the round stays OPEN; manual Attendance still works |
| Activate QR | Same credential resumes. The expiry is not extended: a running first-check-in countdown keeps counting while paused | Allowed again | Allowed again | Untouched |
| Reset QR (`reset_qr`) | Old QR permanently invalid, a new QR must be downloaded or started | New QR only | New QR | OPEN round is retired and its marks audited (previous Deactivate behaviour) |

Implementation notes:

- `deactivate_qr`, `activate_qr` and `reset_qr` are separate `/api/app` actions. `deactivate_qr` no longer calls `resetLessonQr`; Reset is `reset_qr`. An already-open old client that still sends `deactivate_qr` now pauses instead of resetting.
- The pause is the audit row `qr-deactivated:<identity>:<qr_revision>` (no schema change, no migration). Keying it by the revision means a Reset or any material change supersedes it automatically. Every check-in write, Start QR and Download QR also re-checks it inside the same transaction. Activate removes the row and writes a `QR_ACTIVATED` history row; `QR_DEACTIVATED` is the pause row itself.
- Cancel and Restore keep the pause as it was: Restore never re-enables a QR that a teacher deactivated.
- Permissions: Main Admin and the Class team (`authorizedQrLesson`). A saved legacy Substitute grants no QR access (feature retired by owner decision 2026-10-09). Restore gained no new permission.
- Cancel/Restore hand-back: `UPDATE lesson_instances SET qr_revision=? WHERE id=? AND status=? AND qr_revision=snapshot+1`. A Reset QR or material change that moved the revision in the meantime no longer matches, so it is never undone. Replacement cancel/restore is out of scope: it moves the QR to another lesson and keeps its own rules.
- No Zoom, Google Calendar or provider write is added or changed.
- Concurrency: Deactivate/Activate lock the credential row (`lock_version`) and insert/delete the pause row in one batch guarded on lesson status, revision, token, schedule and permission.

Tests: `tests/qr-lifecycle.test.mjs` (Deactivate/Activate/Reset/permissions/expiry/concurrency, SQLite and PostgreSQL) and `tests/zoom-soft-restore-qr.test.mjs` (Soft Cancel/Restore on Zoom Weekly Slot, Zoom One-Class, non-Zoom Regular and non-Zoom Extra). Real staging and provider QA: NOT RUN.

## Database and migration review

Additive SQLite `0019_lesson_qr_credentials` and PostgreSQL `0023_lesson_qr_credentials`, with journal entries and both schema models:

- `teachers.qr_expiry_minutes`, constrained to the five supported options.
- `lesson_instances.qr_revision`, a monotonic invalidation counter.
- `lesson_qr_credentials`, one issuance/countdown row per exact occurrence, unique token hash, opaque access code, saved revision/revocation, first successful check-in, duration/deadline snapshot, and a nonnegative transaction lock/assertion counter. It references the existing lesson, not a parallel Attendance model.
- Material lesson changes (date/time, teacher/substitute, slot, type and Replacement source, and any status change other than the Soft Cancel / Restore pair below) increment the revision even if later changed back. Soft Cancel and Restore of the exact Regular or Extra lesson hand the revision back (see QR lifecycle), so the revision is no longer strictly monotonic across that one pair. Class archive/status changes revoke issuance. Rotation preserves an existing timer/deadline. Deleting an occurrence cascades only its credential.
- Legacy Session QR URLs/deadlines are backfilled without changing Sessions, records or Notes. Already-issued legacy expiry is never extended or revived; an existing first QR check-in also caps the backfilled deadline at the default 15-minute duration.
- PostgreSQL uses the private `brightpath` schema, explicit trigger search paths, RLS, and no public/anonymous grants for credentials.
- `postgres-d1-adapter` translates only explicit QR lock/clock markers to `FOR SHARE` / `clock_timestamp()`; existing transaction and timezone handling remain intact.

Migrations were exercised only against disposable in-memory SQLite/PGlite fixtures. No staging/production migration was run. Review and apply the appropriate migration through the existing approved process before deploying code. Printable credentials are ephemeral operational state, outside the existing system-recovery allowlist; a full recovery that removes them requires reissuance, rather than reviving old images.

## Validation record

See `validation.json` for final command results and `changed-files.txt` for the exact file list. Local browser artifacts are in `/tmp/brightpath-qr-artifacts` for this workspace.

`npm run test:qr:browser` mounts the actual download component using synthetic API fixtures and checks pagination, inherited Class/back link, presets, manual add/remove, cross-page state, selection counts, one download per batch, error identification and 390/820/1440px layouts. It renders actual PNG bytes and ZIP entries, OCRs visible labels and decodes the QR at full and half resolution. Browser QA requires local Chromium and Tesseract; it is a separate script from the Node unit suite.

All SQL fixtures, Students, attendance and provider calls are isolated/synthetic. Embedded PostgreSQL exercises the production SQL dialect and transactional batches; it is not a live multi-connection staging database or provider test. Physical print/camera scanning and real A/B teacher sessions remain separate staging QA.

## Next gate

Review the Draft PR, inspect CI, separately authorize staging migration/deployment, then verify real QR scanning, printed images, concurrent Students, Teacher A/B/Main Admin, Regular/Replacement/Extra/multiple slots, timer boundaries, Manual/Note/Finalize, History/Reports and unchanged Calendar/Zoom behavior on the deployed SHA. Production release requires user approval. No merge or deployment was performed in this task.
