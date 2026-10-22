# Download QR: future lesson Start

Source baseline: `f1312611af9a54a6f209278795796fab8b9182f0` (`origin/main`, fetched before branch creation).
Branch: `feat/download-qr-future-start`. Draft PR only; no merge, deployment or remote migration authorized/performed.

## Contract and impact

Download QR lists the next 30 eligible persisted/projected Regular, Extra and Replacement occurrences chronologically, with the existing ten-per-page selection/export flow. Listing writes nothing. A selected projected Regular is resolved from current server recurrence rules to the same deterministic, slot-qualified identity used by rolling materialization. Cancellation/reschedule tombstones suppress projections, including moved original dates. Stale requests cannot supply schedules, teachers or create duplicate identities. A schedule change at the same deterministic identity uses the current authoritative time.

Rolling materialization remains eight future Regular lessons per active Weekly Slot. An explicitly issued future occurrence outside that horizon is retained only while it matches the active recurrence. No provider resource is created by listing, resolving, exporting or Start QR. Existing provider maintenance is unchanged.

Existing Class-team operational rights are independent of scheduled teacher attribution. Start rechecks those rights plus the exact occurrence's Substitute in SQL. An outside Substitute receives no projected siblings or class-wide rights. QR policy and Attendance attribution remain owned by the effective responsible teacher; the initiating account/teacher is separately audited.

Today's lesson starts directly. A future-date lesson requires one native confirmation containing the date/time; cancellation sends no POST. Start opens the same authoritative Attendance Session immediately, with no Present records, completion or countdown merely from pressing Start. Existing Regular/Replacement shared credentials and independent Extra credentials remain intact. Repeated requests reuse the unique occurrence session and never reset activation or the first-success countdown.

For activation before scheduled start, the hard deadline is the earlier of scheduled end + 15 minutes and activation + scheduled duration + 15 minutes (overnight duration included). This gives the usual lesson-length window starting now, rather than keeping it open until a future date. First committed QR Present can shorten it using the existing configured validity; No Time Limit still respects this hard bound. Rotating the credential for the same exact occurrence retains activation bounds; moving to a different effective occurrence clears them. Zero scans finalize at the hard deadline. Existing scheduled automatic scanning remains unchanged when Start was not used. At expiry/all roster marked, existing finalization writes remaining Absent and closes exactly once. Cron includes early sessions even when their scheduled day is in the future.

Class Detail retains its layout and existing future controls. Its authoritative projection now includes future sessions outside the selected week, exposes OPEN, and retains finalized future cards as CLOSED until their scheduled day. Live QR consumes activation bounds. Scheduled date/time remains unchanged; history/report calculations and completion rules are unchanged. Start joins existing commit-triggered teacher update publication; cron retains existing close notification.

Direct consumers: Download QR GET/POST, QR validation/check-in, session/roster projection, Class Detail state, live QR clock, finalization/cron, rolling lesson maintenance. Conditional consumers: History, Reports, existing cross-user update channels. Protected: Zoom, Google Calendar, import mappings, Class Model V2/slot identities, past Attendance/Notes and report calculations. Nullable additive SQLite/Postgres migrations are authored and exercised only in local fixtures; remote migration/deployment is NOT RUN.

Relevant current Notion Requirements, Decision Log, QA Evidence and Coverage Map were read. This report is source evidence, not a live Notion sync or staging acceptance.

## Validation

QA families: QR-01–06, LES-03/04, HIS-01/03/04, RPT-03, RF-01/04, plus Class Model V2/rolling-window protection.

- Focused runtime: SQLite and PGlite/Postgres, future/today starts, exact Substitute authorization, Class-team rights, Regular/Extra/Replacement identity, early scan, first-success timer, no-limit and zero-scan expiry, duplicate starts/check-ins, cancellation/revoked permission/stale schedule, rollback, multi-slot next-30 projection, selected-only persistence, rolling-eight retention, authoritative future OPEN/CLOSED outside selected week.
- Existing QR/workflow/auto-finalize/materialization regression suite: 78/78 PASS before final projection check; further final results recorded below.
- Synthetic Chromium: actual Download QR component, today direct, future confirm/cancel, exact POST, OPEN feedback, disabled repeat button, three pages of ten, preserved selections and errors. PASS. Script: `scripts/test-qr-future-start-browser.mjs`; local evidence `/tmp/brightpath-future-start-qa/evidence.json`.
- Initial full run identified legacy test fixtures missing new nullable columns and a missing sqlite3 CLI. Fixture setup and migration-tail expectation updated; affected reruns pass. SQLite CLI downloaded/extracted only under `/tmp/qr-sqlite`.

Final verification:

- Full `npm test` (with local sqlite3 on PATH): **2,187/2,187 PASS**, zero failures/skips. The full run includes its production build.
- Final Start QR runtime suite: **16/16 PASS**, including the later same-occurrence credential-rotation deadline checks.
- Projection/Class Detail/cancellation focused suite: **46/46 PASS**; QR/workflow/materialization focused suite: **78/78 PASS**. Historical/correction/migration fixture reruns also PASS.
- Final synthetic Chromium script: **PASS**, including preserving clickable lesson-label selection; durable evidence in `browser-evidence.json`.
- Separate final `npm run build`: **PASS**.
- Lint: zero errors; final targeted run has one pre-existing unused `editAttendance` warning. Full lint initially showed an additional pre-existing Zoom Import warning; the introduced hook warning was corrected.
- Supplemental `tsc --noEmit`: **not clean**, 42 diagnostic locations/codes identical to a fresh archive of baseline `f131261`; no added diagnostic locations/codes. Existing diagnostics are outside this feature and remain unresolved.
- `git diff --check`: **PASS**. Conflict-marker scan: **zero matches** across all 28 affected files.
- No remote migration, deployment, real staging/provider QA or production release performed. PR/CI status is reported in the task handoff.

## Staging handoff — NOT RUN

After review/CI and separately authorized migration/deployment, use ChatGPT Work to test the deployed PR SHA. Record environment, exact deployed SHA, real role, MYT timestamp, steps, expected/observed and evidence for every case. Existing staging evidence on older SHAs is stale.

1. Main Admin and real Class-team Teacher: open Download QR; verify Regular/Extra/Replacement ordering, multi-slot identities and 30 results over 3 × 10 pages; verify selections persist. Confirm GET does not create rows and routine materialization remains eight per slot.
2. Real outside Substitute: only its assigned occurrence can list/export/start; unrelated occurrence/class/projected siblings are denied. Verify removed/reassigned duties stop access. Class-team members retain current operational rights.
3. Today's eligible lesson: Start without confirmation. Future lesson: cancel confirmation (no activation), then confirm once; verify exact displayed scheduled date/time and immediate OPEN. No extra activation banner. Check initiating account/teacher/time/occurrence audit.
4. Keep Class Detail open in another authenticated tab/device. After Start, verify the same occurrence/session is OPEN on refresh/publication, including outside the currently selected week. Open existing Continue Attendance; QR must display and accept a real enrolled student's early scan. Original date/time/type/source remain unchanged.
5. Race two Start requests and retry after response loss. Verify one Session/audit, same credential and unchanged activation/deadline. Double-submit one student's QR; exactly one Present and original first-success time remain.
6. Check 5/10/15/20/30-minute policies and No Time Limit; change Settings after first success without extending snapshot. Observe expiry just before/at hard bound, overnight lessons and zero scans. Leave all browsers closed and verify cron safely finalizes future-day sessions; remaining Pending become Absent once.
7. Mark all active students before deadline; verify existing immediate finalization. Manual Finalize retains confirmation, optional Notes and existing correction provenance. Class Detail future card refreshes to CLOSED, never immediately on Start. Historical Attendance and monthly/student/class/teacher Reports retain original calculations and dates, without double-counting Replacement.
8. Predownload a separate lesson without Start; early scan fails, scheduled scan succeeds and starts the normal first-success timer. Repeated exports never activate or reset it. Cancelling/replacing/rescheduling/archiving invalidates stale codes. A projected issued lesson survives rolling maintenance if schedule is unchanged.
9. Verify mobile/desktop download and native confirmation usability. Check cross-user updates on completion. Assert no Zoom/Google provider writes from these new actions; unrelated provider configuration/mappings remain unchanged.

Real staging/provider QA, remote migration, production release and deployment are NOT RUN. Next gates: Draft PR review/CI, separately approved staging migration/deployment, real-role QA, then release decision.

## Affected files

- `app/api/app/route.ts`
- `app/api/qr-download/route.ts`
- `app/page.tsx`
- `app/qr-download/page.tsx`
- `db/schema.postgres.ts`
- `db/schema.ts`
- `docs/qa/download-qr-future-start/README.md`
- `docs/qa/download-qr-future-start/browser-evidence.json`
- `drizzle-postgres/0030_qr_manual_activation.sql`
- `drizzle-postgres/meta/_journal.json`
- `drizzle/0025_qr_manual_activation.sql`
- `drizzle/meta/_journal.json`
- `lib/attendance-auto-finalize.ts`
- `lib/attendance-finalization.ts`
- `lib/lesson-qr-window.ts`
- `lib/lesson-qr.ts`
- `lib/qr-download-selection.ts`
- `lib/qr-manual-start.ts`
- `lib/qr-upcoming-lessons.ts`
- `lib/regular-lesson-materialization.ts`
- `scripts/test-qr-future-start-browser.mjs`
- `tests/qr-download-selection.test.mjs`
- `tests/qr-future-start.test.mjs`
- `tests/staging-migration-runner.test.mjs`
- `tests/support/attendance-integrity-runtime.mjs`
- `tests/support/qr-workflow-runtime.mjs`
- `tests/system-bug-4-runtime.test.mjs`
- `worker/index.ts`
