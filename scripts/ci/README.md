# Required two-shard validation

`validate.yml` runs the unchanged business suite on two independent Ubuntu runners.
Each installs dependencies, runs inventory/CI guard tests and diff/conflict checks,
lints, builds its own dist and runs its assigned files with Node process isolation.
SQLite CLI, in-memory SQLite, PGlite, provider simulations and native runtime tests
remain mandatory. There is no baseline in routine CI and no experimental workflow.

The stable aggregate check is **Lint, build and test BrightPath**, retaining the
previous job name/id. It uses `always()` and requires successful Node 22 migration
installation and both Node 24 shards, then validates uploaded evidence. Missing
artifacts, wrong SHAs, failed/cancelled tests, unexpected skips/TODOs, duplicate or
missing files/completions, and per-file or total count drift fail validation.
Only the exact existing Windows-only helper skip is approved on Ubuntu.

## Inventory updates, including PR307

The manifest covers all 299 files, including lesson Platform overrides, Student QR page revalidation,
`tests/qr-restart-download.test.mjs` for restarted-lesson downloads and
`tests/zoom-cross-account-migration.test.mjs` (added by hand from a measured local run: 13/13, no skips; raised by hand to 18/18 for the migrated-Class recovery cases; raised by hand to 19/19 for the Issue #373 Teacher authorization cases),
`tests/zoom-account-4-migration.test.mjs` (added by hand to shard 1 from a measured local run: 15/15, no skips),
`tests/zoom-host-routing.test.mjs` (added to shard 1 from a measured local run: 8/8, no skips) and
`tests/zoom-import-host-routing.test.mjs` (incrementally added to shard 1 from the measured Windows Node 24 run at `1d38d56`: 6/6, no skips, 55,282.958 ms; no full Linux rebalance or other count/skip changes) and
`tests/qr-activation-cutoff.test.mjs` (incrementally added to shard 0 from the measured Windows Node 24 run at `c9477c8`: 13/13, no skips, 19,598.8903 ms; no full Linux rebalance or other count/skip changes) and
`tests/team-class-reminder-recipients.test.mjs` (incrementally added to the lighter shard 1 from a measured Windows Node 24 run on base `8308bf2`: 9/9, no skips, 53,666.866 ms; no full Linux rebalance or other count/skip changes) and
`tests/zoom-duration-resolver.test.mjs` (incrementally added to the lighter shard 0 from a measured Windows Node 24 run on base `ad102f8`: 15/15, no skips, 6,709.6695 ms; no full Linux rebalance or other count/skip changes) and
`tests/zoom-copy-and-switch-sync.test.mjs` (incrementally added to the lighter shard 0 from a measured Linux Node 22 run on base `ad102f8`: 15/15, no skips, 18,600.38641 ms; no full Linux rebalance or other count/skip changes) and
`tests/teacher-label-colors.test.mjs` (incrementally added to the lighter shard 0 from a measured Linux Node 22 run on base `ed903fa`: 14/14, no skips, 5,326.533795 ms; raised by hand to 15/15 for the client-bundle username check, 4,992.935194 ms; no full Linux rebalance or other count/skip changes) and
`tests/zoom-extra-recurring.test.mjs` (raised by hand from 8 to 24 and `tests/shared-class-components-runtime.test.mjs` from 30 to 32 for the recurring Zoom Extra Cancel/Restore cases, from measured Linux Node 22 runs: all pass, no skips; no rebalance or other count/skip changes) and
`tests/zoom-soft-restore-qr.test.mjs` (incrementally added to the lighter shard 0 from a measured local run: raised to 9/9, no skips, 13,996.727208 ms, for the unified QR lifecycle modes) and `tests/qr-lifecycle.test.mjs` (incrementally added to shard 1 from a measured local run: 9/9, no skips, 8,822.27985 ms; no full rebalance or other count/skip changes). and
`tests/zoom-extra-recurring.test.mjs` (24 to 27) and `tests/zoom-approval-email.test.mjs` (4 to 6, then 6 to 8 for the Main Admin rejection notice) (raised by hand for the Zoom-independent Extra approval, ordering, cancel and ready-notice cases, measured locally with Node 22.23.5: all pass, no skips; no rebalance or other count/skip changes) and
`tests/zoom-booking-email.test.mjs` (raised by hand from 15/15 to 19/19 for the Teacher-requesting-for-another-Teacher email cases, measured locally, no skips; no rebalance or other count/skip changes) and
`tests/zoom-account-2-old-hidden.test.mjs` (incrementally added to shard 1 from a measured local Linux Node 22 run: 5/5, no skips, 69.313022 ms; no rebalance or other count/skip changes). `tests/zoom-class-detail-copy-link.test.mjs` (added by hand to shard 0 from a measured local Linux Node 22 run: 3/3, no skips, 9568.484622 ms; no rebalance or other count/skip changes). `tests/zoom-regular-soft-cancel.test.mjs` (raised by hand from 30/30 to 32/32 for the one-time Zoom Soft Cancel/Restore cases, measured locally with Node 22.23.5: all pass, no skips; no rebalance or other count/skip changes). `tests/zoom-extra-cancelled-slot-release.test.mjs` (added by hand to the lighter shard 1 from a measured local Linux Node 22 run: 6/6, no skips, 7251.050444 ms, for releasing a Soft Cancelled Extra's Zoom time; no rebalance or other count/skip changes). `tests/teacher-label-colors.test.mjs` (raised by hand from 16/16 to 19/19) and `tests/class-card-weekly-schedule.test.mjs` (5/5 to 6/6) for the Classes and Class Detail two-tone surface and multi-Teacher display, measured locally with Node 24: all pass, no skips; no rebalance or other count/skip changes. Future file additions/removals `tests/zoom-slot-reconciliation.test.mjs` (raised by hand from 30/30 to 37/37 for the one-meeting-per-Class Edit Class and Add Class cases, measured locally, no skips; no rebalance or other count/skip changes).
`tests/zoom-schedule-smooth-cancel.test.mjs` (incrementally added to the lighter shard 1 from a measured Linux Node 22 run: 13/13, no skips, 1,496.754089 ms) and `tests/zoom-account-logins.test.mjs` (added by hand to the lighter shard 1 from a measured local Linux Node 22 run: 7/7, no skips, 81.345294 ms; no rebalance or other count/skip changes) and `tests/zoom-extra-loan.test.mjs` (raised by hand from 21 to 27 for the prompt loan-move confirmation and loan notice cases, measured locally, no skips; no rebalance or other count/skip changes).
`tests/schedule-teaching-team.test.mjs` (incrementally added to the lighter shard 0 from a measured Linux Node 22 run: 9/9, no skips, 1,799.291695 ms, for the Teaching Team option on one-off Extra and Replacement lessons) and `tests/zoom-extra-loan.test.mjs` (raised by hand from 27 to 28 for the Teaching Team Extra approval case, measured locally, no skips; no rebalance or other count/skip changes).
`tests/zoom-extra-loan.test.mjs` (raised by hand from 28 to 30 for the Extra without a Weekly Slot cases, measured locally, no skips; no rebalance or other count/skip changes).
`tests/centre-calendar.test.mjs` (added by hand to the lighter shard 1 from a measured local Linux Node 22 run: 7/7, no skips, 723.06244 ms, for the Main Admin Centre calendar; no rebalance or other count/skip changes).
`tests/lesson-recordings.test.mjs` (added by hand to the lighter shard 1 from a measured local Linux Node 22 run: 11/11, no skips, 203.467053 ms, for Attendance History recording links; raised by hand to 13/13 for the 3-hour Zoom check window and pasting a link while waiting; no rebalance or other count/skip changes).
`tests/attendance-removal.test.mjs` and `tests/attendance-removal-workflow.test.mjs` (added by hand to the lighter shard 1 from measured local Linux Node 22 runs: 8/8 and 4/4, no skips, 107.466112 ms and 6,264.995051 ms, for Main Admin Remove and Restore of finalized Attendance; the workflow file raised by hand to 10/10 for Start QR after Remove, measured locally, no skips; no rebalance or other count/skip changes).
`tests/zoom-evening-booking-runtime.test.mjs` (raised by hand from 27/27 to 31/31 for Weekly Slots that share one Zoom meeting in the Zoom Schedule list, measured locally, no skips; no rebalance or other count/skip changes).
`tests/zoom-replacement-original-cleanup.test.mjs` (raised by hand from 42/42 to 45/45 for the meeting link of approved Replacements on host-verified accounts, measured locally, no skips; no rebalance or other count/skip changes).
`tests/account-theme-runtime.test.mjs` (raised by hand from 12/12 to 13/13 for the timetable grid lines in Dark Mode, measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes).
`tests/shared-class-components-runtime.test.mjs` (raised by hand from 32/32 to 36/36 for when Class Detail offers "Retry original Regular recovery", measured locally, no skips; no rebalance or other count/skip changes).
`tests/weekly-slot-meet-code.test.mjs` (added by hand to the lighter shard 0 from a measured local Linux Node 22 run: 6/6, no skips, 12,428.090054 ms, for the Weekly Slot Google Meet code and the Class Detail Zoom passcode; no rebalance or other count/skip changes).
`tests/replacement-cancel-after-start.test.mjs` (raised by hand from 13/13 to 19/19 for Replacements of a Regular that already started or ended, measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes).
`tests/zoom-scheduling-board.test.mjs` (raised by hand from 16/16 to 17/17 for the scroll-to-top on every page change case, measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes).
`tests/class-teacher-filter.test.mjs` (added by hand to the lighter shard 1 from a measured local Linux Node 22 run: 4/4, no skips, 149.121924 ms, for the Teacher avatar filter on Classes and My Classes; no rebalance or other count/skip changes); raised by hand to 5/5 for the Trial Class and Teacher-first rules, measured locally, no skips).
`tests/zoom-slot-reconciliation.test.mjs` (raised by hand from 37/37 to 45/45 for the Zoom period planner, the night switch and one-row Class cases) and `tests/weekly-slot-end-date.test.mjs` (16/16 to 17/17: a Zoom row's End Date is now a Zoom change, a non-Zoom row's is not), measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 45/45 to 54/54 for the staging QA of 2026-12-24 (H1: a day moved by an earlier row goes back to its own time; H2: one duplicate rule for Add Class, Import and Edit Class; Import schedules the same meeting from its rows), measured locally with Linux Node 24: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 54/54 to 59/59 for the owner rule of 2026-12-25 (rows on one Zoom account share one time, all lessons at once up to fifty, End Date filled to the fiftieth), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/team-class-reminder-recipients.test.mjs` was then raised by hand from 9/9 to 11/11 for Class Reminders needing an enrolled Student, measured locally: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-account-4-migration.test.mjs` was then raised by hand from 15/15 to 16/16 for the account name in Class Detail, measured locally: all pass, no skips; no rebalance or other count changed.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 59/59 to 61/61 (End Date set again on every Start Date change, different times on one Zoom account) and `tests/calendar-response-repair.test.mjs` by one (a partial Calendar failure is not shown), measured locally: all pass, no skips; no rebalance or other count changed.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 61/61 to 72/72 (Edit Class keeps Extras and Replacements on the weekly Zoom meeting, two of the cases also on PostgreSQL), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 72/72 to 81/81 and `tests/zoom-extra-loan.test.mjs` from 30/30 to 31/31 (an Extra borrows the last lesson of the Class and follows a changed End Date), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 81/81 to 89/89 (Permanent Remove puts Zoom back to the Weekly Schedule, one of the cases also on PostgreSQL), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
Then raised by hand: `tests/zoom-lifecycle-v3.test.mjs` from 54/54 to 63/63 and `tests/zoom-extra-loan.test.mjs` from 31/31 to 32/32 and `tests/lesson-platform-override.test.mjs` from 36/36 to 37/37 (a lesson whose Zoom occurrence ID changed), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-lifecycle-v3.test.mjs` was then raised by hand from 63/63 to 67/67 (a lesson whose weekly time Edit Class changed), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-import-mixed-schedules.test.mjs` (9/9) was then added by hand to the second shard for reading mixed schedules in Import from Zoom, measured locally: all pass, no skips; no rebalance or other count changed.
`tests/zoom-class-leaves-and-returns.test.mjs` (6/6) was then added by hand to the second shard for a Class that leaves Zoom and returns, measured locally: all pass, no skips; no rebalance or other count changed.
`tests/extra-approval-background.test.mjs` (6/6, 6009 ms) was then added by hand to shard 1 for the Extra approval that answers before Zoom, measured locally: all pass, no skips; no rebalance or other count changed.
`tests/zoom-schedule-read-races-runtime.test.mjs` was then raised by hand from 3/3 to 6/6 for an action that finishes after a week switch, measured locally: all pass, no skips; no rebalance or other count changed.
`tests/attendance-correction-provenance.test.mjs` was then raised by hand from 5/5 to 9/9 (a Teacher confirming a QR check-in), measured locally with Linux Node: all pass, no skips; no rebalance or other count changed.
`tests/monthly-lesson-note-reminders.test.mjs` (11/11) was then removed from shard 1 with the monthly missing Lesson Note email (owner decision 2026-12-31); `tests/weekly-lesson-note-reminders.test.mjs` checks that neither email is sent; no rebalance or other count/skip changes.
`tests/zoom-slot-reconciliation.test.mjs` was then raised by hand from 89/89 to 94/94 (a Start Date moved earlier puts the new lessons on Zoom, two of the cases also on PostgreSQL), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/class-edit-save-sync-runtime.test.mjs` was then raised by hand from 9/9 to 11/11 (Edit Class cleans up old Google events with a date PostgreSQL accepts), measured locally with Linux Node: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-migration-center.test.mjs` (29/29) was then removed from shard 0 with the temporary Zoom Migration Center (owner decision 2026-12-31), and `tests/zoom-cross-account-migration.test.mjs` raised by hand from 19/19 to 24/24 for the shared-engine checks kept from it, measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes.
`tests/zoom-slot-lines.test.mjs` (9/9) was then added by hand to shard 0 for one Class Detail line per Zoom Meeting ID, measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes.
`tests/qr-live-navigation.test.mjs` was then raised by hand from 2/2 to 6/6 (Download QR opens over Class Detail and returns without reloading the website), measured locally with Linux Node 22: all pass, no skips; no rebalance or other count/skip changes.
`tests/qr-live-navigation.test.mjs` was raised from 6 to 8 expected tests for abandoned navigation and pending QR writes; full CI validation is required.
`tests/qr-live-navigation.test.mjs` was then raised by hand from 8/8 to 10/10 (browser Back closes only the confirmation; Forward reopens Download QR inside the app), measured locally with Linux Node 24: all pass, no skips; no rebalance or other count/skip changes.
`tests/teacher-row-icon-actions.test.mjs` (3/3, 45 ms) was then added by hand to shard 0 for the icon-only Teacher row actions, measured locally: all pass, no skips; no rebalance or other count changed.
fail inventory validation with regeneration guidance; no file can be silently
omitted. Per-file expected counts also detect changes inside an existing file.

After intentional test changes, run a complete local control on Linux with Node 24,
locked dependencies and sqlite3 available, then explicitly review regenerated
assignments, counts and skip identities:

```
npm run build
node scripts/ci/benchmark.mjs baseline
node scripts/ci/balance-shards.mjs /tmp/brightpath-benchmark-baseline/result.json
node scripts/ci/benchmark.mjs verify
node --test scripts/ci/validation-contract.test.mjs
node scripts/ci/benchmark.mjs 0
node scripts/ci/benchmark.mjs 1
node scripts/ci/benchmark.mjs aggregate /tmp/brightpath-benchmark-0/result.json /tmp/brightpath-benchmark-1/result.json
```

The opt-in local `baseline` mode deliberately bypasses old inventory checks to
permit regeneration. Routine CI never invokes it. Regeneration requires a complete
successful control from the current file inventory with exact skip evidence.
Commit both test-shards.json and test-expectations.json after review. Do not bless
an unexpected skip simply to make CI pass. Expected counts are intentionally
strict; intentional dynamic test-count changes require reviewed regeneration.

Balancing uses longest measured file duration first, assigning to the lighter
shard with deterministic ties. Regenerate the manifest from a complete measured control after inventory changes.
Local weights did not perfectly predict hosted timings; future tuning should use
hosted evidence without changing assertions or coverage.

Artifacts contain raw events, failures, complete per-file timing/counts, exact
skips, source SHA, wall time, CPU/available parallelism/memory and GNU time resource
usage. Peak RSS is not a simultaneous whole-process-tree memory profile. Sum full
GitHub job durations for runner usage; billing rounds jobs and depends on plan.

## Required repository checks

Classic branch protection could not be read: GitHub returned 403 Resource not
accessible by integration. The rulesets list was empty. A repository admin must
verify Settings > Branches/Rulesets before merge. If the existing required check is
`Lint, build and test BrightPath`, no rename is needed. The separate Node 22 check
also retains `Validate migration dependency install (Node 22)`. If settings require
the experimental `Benchmark inventory and results` or another removed check, replace
that requirement with the stable aggregate after this PR's new workflow passes.
No repository settings are changed by this PR.

Historical experiment: run 42591462909 passed all 251 files / 2546 pass / 1 skip.
Control tests 1178.08s; shard tests 608.01s and 398.33s. The full experiment included
a control and is not the runtime/cost of normal validation. See PR308 for the latest
adoption run and outcome; BENCHMARK-RESULTS.md records earlier local evidence only.

## Manual teacher release (`deploy-staging.yml`)

The teacher staging release uses the same Two-Shard CI V2 gates instead of one
full-suite process. On manual dispatch from `main` with `RELEASE TEACHERS` and a
full 40-character `release_sha`, the jobs are:

1. `release-gate` validates the confirmation, ref and SHA format.
2. `migration-install` (Node 22) and `test-shards` (Node 24, shards 0 and 1) check
   out exactly `release_sha`, verify `HEAD`, and run the same steps as `validate.yml`.
3. `aggregate` requires both results, runs `benchmark.mjs aggregate` on the
   release shard artifacts, and confirms the aggregate source SHA equals `release_sha`.
4. `deploy` runs only when every job above succeeded. It is the only job bound to
   the `teacher-release` environment and the only job that references Cloudflare
   secrets: `npm ci`, `npm run build`, `npm run diagnose:staging-config`,
   `npm run deploy:staging`.

Workflow-level concurrency `brightpath-staging-deployment` still queues releases.
A failed, cancelled or skipped validation job skips deployment.
