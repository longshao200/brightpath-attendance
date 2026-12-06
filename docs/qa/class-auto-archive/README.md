# Automatic Class Archive

Source baseline: `cabba0c984d186bd70e8689fc749e54264c7c7c0` (`origin/main`). Branch: `feature/automatic-class-archive`.

## Contract and impact

The existing backend Cron checks every five minutes in Asia/Kuala_Lumpur. Test scheduled execution remains disabled. A Class must be ACTIVE, have at least one ACTIVE Weekly Slot, and every ACTIVE Slot must have a nonempty End Date strictly before today. DISABLED Slots do not participate. A Class without active Slots retains its existing legacy behavior. End Date itself remains a teaching day.

Any OPEN Attendance Session defers the entire Class. An ongoing ACTIVE/REPLACED lesson (including Extra/Replacement and yesterday's overnight lesson) also defers it. An unmaterialized overnight Weekly Slot on its final teaching day is protected until its end time.

The archive transaction locks the Class, Slots and lessons, rechecks eligibility using the database wall clock, inserts one durable archive receipt, archives the Class, and soft-cancels future REGULAR/EXTRA/REPLACEMENT lessons with ACTIVE/REPLACED status. Lessons with any Attendance Session and historical/completed lessons are untouched. Replacement source links remain unchanged; cancellation does not call source restore. A competing/stale archive cannot insert another receipt after the Class has become inactive. Failure rolls back archive, receipt and cancellations together.

Attendance, Lesson Notes, enrolments, Weekly Slots and all Zoom mappings/meetings are preserved. There is no Zoom API call in this service and no schema migration. The existing audit_logs table stores archive evidence and mutable retry state, consistent with the repository's existing ledger pattern.

## Effects and retries

After commit, a compare-and-swap receipt lease serializes live invalidation and Google cleanup. The receipt records invalidation independently from pending cleanup, survives Worker interruption, and is reclaimable after ten minutes. A refresh-channel outage does not block Google cleanup; both effects retain independent retry state. Both archive and effect failures remain retryable; a failed archive attempt does not block pending effects from earlier commits. Calendar work is bounded to twenty lesson cleanup calls total per run, with remaining mappings resumed later.

Google cleanup uses the existing deleteOwnedFutureGoogleEvent policy: only captured BrightPath-owned Google event mappings, exact Calendar/event identity, no title-based discovery; 404/410 count as success, failures retain mappings/diagnostics. Automatic cleanup additionally excludes ongoing, historical, completed and Attendance-backed lessons. No unowned Google event is discovered or removed. As with existing provider cleanup, a provider success followed by a local receipt/mapping failure may repeat the same idempotent DELETE; it cannot create another event or booking. Refresh delivery is at least once after an uncertain outcome and is an idempotent invalidation.

The existing private update channels invalidate app, attendance and zoom scopes for Main Admins, Class Teachers/Teaching Team, and assigned/substitute teachers from the Class's lessons. This refreshes Class Detail, lists, Dashboard, Timetable, Zoom Schedule and Attendance consumers without a full-page reload. No lesson/student identifiers or notes are added to channel payloads.

Archived Classes projects an Auto Archived label from current archive receipts. Completed effect receipts retain that label. Both Zoom and non-Zoom Restore retire the current receipt atomically with activation; Permanent Remove retires it with local removal. Pending retries recheck that receipt before provider cleanup. Restore does not automatically reactivate cancelled Replacement/Extra lessons, and expired Slots can make a restored Class eligible again at the next check unless the schedule is extended.

## Validation and release gates

Automated coverage: `tests/class-auto-archive.test.mjs`, plus the existing Weekly Slot End Date, Attendance integrity/recovery, Replacement lifecycle, Calendar cleanup, provider Class Restore and teacher update suites.

Applicable QA families: CLS, LES, QR, HIS, TIM, RF, CAL, ZM, REC. Relevant existing cases include CLS-02/03/04/05, LES-02, TIM-01, RF-01/04, CAL-03, ZM-08, HIS-03 and QR-01. The manual cases below are NOT RUN on staging.

Final local validation (Node 24.19.0, Linux):

- Feature suite: 23/23 PASS. Focused lifecycle/End Date/recovery/provider Restore/Calendar/refresh suites: 55/55 PASS before the last two feature cases were added; the final full suite includes all 23 feature cases.
- Final `npm test`: 279 files, 2,875 tests, 2,874 passed, zero failed/cancelled, one existing approved Windows-only skip, including its production build. Run with the repository benchmark reporter through NODE_OPTIONS to retain per-file evidence. Control artifact: `/tmp/brightpath-auto-archive-control/result.json` (ephemeral local evidence).
- Standalone `npm run build`: PASS.
- `npm run lint`: PASS (zero errors, two existing warnings in app/page.tsx and components/zoom-import.tsx).
- CI manifests regenerated from the complete passing control. Inventory: 279 files exactly once; CI safeguard tests: 16/16 PASS. The approved skip identity is unchanged.
- `git diff --check` and conflict-marker scan: PASS. Final source diff reviewed locally; human PR review remains pending.
- CI, staging, real Zoom/Google QA and production release are separate gates. See the PR for CI status.

Initial full npm test identified the missing workspace sqlite3 CLI and an exact-query-anchor test incompatibility; the CLI was extracted under /tmp for local validation, and the original query anchor was preserved.

No deployment, remote migration, real Google/Zoom write, or production action is part of this change.

## Staging acceptance (requires separately authorized deployment)

Record deployed SHA, role, timestamp in MYT, exact occurrence/provider identities, observed behavior and evidence for each case.

1. Main Admin: expire every active Slot; wait for the five-minute check. Verify one archive, one label, future Regular/Extra/Replacement cancellation, retained source links and no source reactivation.
2. Verify an open-ended sibling, an unexpired sibling, End Date today, DISABLED sibling, and no active Slots. Confirm only eligible Classes archive.
3. Verify Malaysia midnight boundaries and a final-day overnight lesson. Confirm ongoing lessons and OPEN Attendance defer archiving until safe; completed Attendance, notes, QR history and student enrolments remain byte-for-byte consistent.
4. Use Main Admin, Teaching Team, fixed assigned Teacher and exact Substitute in separate clients. Verify active/archived lists, selected Class Detail, Dashboard, Timetable, Zoom Schedule and Attendance refresh automatically.
5. Read Zoom provider state before/after. Verify original meetings, accounts, mappings and imported identity remain unchanged; no Zoom create/update/delete from automatic archive.
6. Inspect Google owned future events for every TEAM recipient and lesson type. Verify only eligible owned events are removed; historical/completed/Attendance-backed and unowned events remain. Simulate a transient failure, then check retry removes remaining mappings without duplicate event creation.
7. Overlap cron deliveries and simulate interruption after DB commit, after invalidation and after provider deletion. Verify one local archive transaction, safe lease recovery, and bounded retry work.
8. Restore both Zoom and non-Zoom Classes while cleanup is pending. Verify receipt retirement and existing restore behavior. Extend End Dates before the next check when keeping the Class active is intended. Re-archive after later expiry and verify a fresh receipt.

Next gate: Draft PR review and CI, followed by separately authorized staging deployment and the real role/provider checks above. Local tests and CI are not staging PASS.
