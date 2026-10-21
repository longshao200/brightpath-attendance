# QR No Limit and Dashboard attendance

Source baseline: GitHub main `ca517745b9b59dd643057aeb7bf002c5bc617020`, verified by connector and fetched from origin before implementation. Branch: `feature/qr-no-limit-dashboard`. Live Notion Current Requirements, Decision Log, QA Evidence and coverage map read; the QA Evidence register's 22 October 2026 combined implementation and clarified No Limit decisions govern this change.

Source implementation: `633d18f32774c4aee486395b353cbec13c5d483b`. [Draft PR #286](https://github.com/longshao200/brightpath-attendance/pull/286) is open and mergeable; not merged.

## Scope and impact

Teacher Settings reloads the authenticated saved setting on each opening (existing conditional mount), tracks saved versus edited values, disables unchanged saves, and reports loading/save errors and success. The card retains Calendar's outer styling with compact internal spacing; Calendar Settings is unchanged.

`0` represents No Limit in the existing policy column. New Teachers default to 0; existing saved settings remain unchanged. No Limit opens at the actual occurrence start and expires strictly at its end +15 minutes, including overnight occurrences. First successful QR check-in records that hard deadline without adding a minute timer. Existing credentials/deadlines are never rewritten by a Settings save. Timed values and first-success/atomic transaction, CLOSED/VOID, revision, revocation, roster and server authorization guards remain intact. PNG export uses the server's snapshot/configuration; No Limit omits both validity and expiry wording, while timed images retain the confirmed duration.

Dashboard uses the shared QR window for statuses and click mode, including grace and earlier snapshotted deadlines. It shows QR Scan Closed and Complete Attendance when unfinished after the deadline, reuses an existing OPEN session, and retains Manual Attendance. A boundary timer/focus reconciliation supplements existing automatic refresh. QR fields are projected locally in Dashboard; Timetable behavior remains unchanged. Regular/Replacement/Extra use actual occurrence schedules; exact Substitute policy ownership remains unchanged.

Direct consumers: Teacher settings API/DB, public QR, PNG/ZIP downloads, Dashboard and Attendance opening. Conditional downstream checks cover History, Reports, lesson types and peer refresh. No Zoom/Calendar/provider behavior or security policy change. No historical Attendance/Note write or backfill. Applicable acceptance IDs: QR-01–06, DASH-01–04, HIS-01/03/04, LES-02–04, RF-01–04. These IDs are staging acceptance coverage, not claims of staging PASS.

## Migration review

Prepared only; no deployed migration applied. PostgreSQL changes the existing column default/check constraint without updating saved rows. SQLite copies existing policies into a replacement column, drops only the old policy column and renames the replacement; it never drops the referenced Teacher table or disables foreign keys. SQLite/PGlite tests apply the complete migration chains, verify a new Teacher defaults to 0 and existing Teachers retain 15, plus legacy QR/session preservation. Deployment must apply the matching migration before exposing the new option; an old database will reject 0 safely.

## Validation

- QR/PNG/policy/identity focused group: 171 passed, 0 failed.
- Dashboard/settings/render follow-up: 127 passed, 0 failed.
- Exact-slot/lifecycle follow-up: 58 passed, 0 failed.
- Final Timetable render harness: 9 passed, 0 failed.
- Final combined UI/settings/lifecycle/slot/migration/render group after all harness updates: 212 passed, 0 failed.
- Separate `npm run build`: PASS.
- Full `npm run lint`: PASS, 0 errors and 2 existing unused-variable warnings (app/page.tsx and components/zoom-import.tsx).
- `git diff --check` and tracked-file conflict-marker scan: PASS.
- Supplemental `tsc --noEmit`: 39 diagnostics on branch and untouched baseline, identical after removing checkout prefixes/line shifts; no new diagnostic.
- Final `npm test`: 2,143 tests; 2,141 passed, 1 failed, 1 skipped (420,380 ms). The sole failure is `tests/class-model-v2-foundation.test.mjs` / SQLite migration relationship integrity: `spawnSync sqlite3 ENOENT`. It reproduces on untouched `ca517745`; no implementation regression remains in the final full run. The new SQLite migrations also pass through the Node SQLite QR fixture chain, and PostgreSQL migrations pass through PGlite. The full command is **not green** while the CLI is absent.
- Draft PR #286 CI: [Validate BrightPath run 39677454759](https://github.com/longshao200/brightpath-attendance/actions/runs/39677454759), IN PROGRESS when checked. Evidence-only follow-up commit may queue another run; no CI PASS claimed.
- Real staging/provider QA: NOT RUN. Migrations prepared, NOT applied. No merge or deployment.

Initial restricted-sandbox tests were superseded by explicit network-enabled execution. Broader runs exposed stripped-import harnesses and old source-shape/migration assertions; those fixtures now link the real shared helper and reflect the new contract. No failed or interrupted attempt is counted as PASS.

## Staging handoff (NOT RUN)

Bind the deployed SHA and record real Main Admin/Teacher role, MYT timestamp, steps and observed evidence for each case. No deployment, provider operation or production migration is authorized here.

1. Open Settings, inspect saved value, edit and revert, save No Limit and each timed choice; navigate away/back and refresh. Check errors and cross-Teacher isolation. Existing saved Teachers must retain their prior setting; a new Teacher defaults to No Limit.
2. Download PNGs before and after saving, including an already active timed QR. No Limit contains no validity/expiry wording; timed PNGs show the server snapshot. Repeated download must not reset or start Attendance/countdowns.
3. Check exact start minus 1 ms, start, end, end+15 minus 1 ms and end+15, plus an earlier timed deadline. Include overnight Extra, linked Replacement and exact Substitute responsibility, and stale/revoked/CLOSED QR cases.
4. Keep Dashboard open across boundaries without reloading. Check QR Scan Closed/Complete Attendance, manual completion, OPEN reuse, CLOSED history and existing automatic cross-role refresh. Verify no Calendar/provider/history change.
5. Review CI and migration diff, then obtain separate approval for migration/staging deployment and real-role acceptance. No merge or deployment in this task.
