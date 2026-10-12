# Student bulk-operation local evidence

Baseline: `7b1bd48c4fc782026fd379f788064746599035f2`; same host and locked dependencies, Node 24.19, migrated local SQLite and in-memory PGlite. Each timing is the median of **three independently seeded trials**. Fixture setup and source compilation are excluded. Before uses the actual base API; after includes the new client dispatch/yield and bounded batches. Authoritative app GET refresh is measured separately. Runs were sequential without competing build/test jobs. No production/staging connection, real Student or external provider.

## Real SQL with no simulated delay

| Engine | Students | Operation | Before → after (ms) | SQL statements | Refresh before → after (ms) |
| --- | ---: | --- | ---: | ---: | ---: |
| SQLite | 1 | enrol | 4.78 → 7.58 | 4 → 6 | 5.15 → 6.21 |
| SQLite | 1 | remove | 1.22 → 16.03 | 4 → 6 | 2.77 → 2.67 |
| SQLite | 1 | archive | 1.01 → 2.60 | 4 → 5 | 2.61 → 2.72 |
| SQLite | 1 | permanent | 2.72 → 13.07 | 21 → 19 | 2.52 → 2.19 |
| SQLite | 63 | enrol | 2.02 → 3.90 | 66 → 12 | 3.03 → 3.37 |
| SQLite | 63 | remove | 1.67 → 12.73 | 66 → 12 | 3.44 → 3.08 |
| SQLite | 63 | archive | 1.06 → 2.84 | 4 → 5 | 3.27 → 3.55 |
| SQLite | 63 | permanent | 3.57 → 14.69 | 21 → 19 | 2.52 → 2.22 |
| PGlite | 1 | enrol | 10.57 → 21.97 | 4 → 6 | 44.06 → 32.61 |
| PGlite | 1 | remove | 8.42 → 19.95 | 4 → 6 | 40.59 → 31.19 |
| PGlite | 1 | archive | 8.98 → 16.87 | 4 → 1 | 39.00 → 29.59 |
| PGlite | 1 | permanent | 36.28 → 36.60 | 21 → 19 | 27.83 → 28.97 |
| PGlite | 63 | enrol | 34.59 → 22.47 | 66 → 12 | 34.90 → 34.39 |
| PGlite | 63 | remove | 31.66 → 19.45 | 66 → 12 | 33.87 → 35.23 |
| PGlite | 63 | archive | 9.70 → 11.14 | 4 → 1 | 35.45 → 33.56 |
| PGlite | 63 | permanent | 38.12 → 36.29 | 21 → 19 | 28.38 → 24.93 |

Enrol/Remove eliminate per-Student writes (66 → 12 statements for 63 Students, across two client batches). PGlite processing improves from 34.59 → 22.47ms and 31.66 → 19.45ms. Permanent Remove reuses #207 transaction/recovery/receipts and reduces projections/audit overhead (21 → 19 statements); the 63-item PGlite median improves modestly from 38.12 → 36.29ms. Archive reduces PostgreSQL round trips 4 → 1 while retaining all cleanup, but its zero-delay processing median increases from 9.70 → 11.14ms. SQLite timings also show overhead/regressions, especially the scheduler/compact projection costs; **these measurements do not demonstrate that every operation is faster in every environment**. Millisecond-scale medians with only three trials are directional, not production latency guarantees. The baseline already used one HTTP request for a bulk mutation; this change reduces SQL round trips rather than claiming fewer HTTP requests in every case.

## Controlled query-delay experiment (not measured network latency)

For this separate experiment, each actual prepared SQL execution is preceded by an artificial **5ms** delay, in both baseline and after; seed/setup and HTTP are not delayed. Only 63-item PGlite cases are included, three fresh trials each. This isolates sensitivity to database round trips and does not establish Hyperdrive or production timings.

| Engine | Students | Operation | Before → after (ms) | SQL statements | Refresh before → after (ms) |
| --- | ---: | --- | ---: | ---: | ---: |
| PGlite | 63 | enrol | 392.35 → 84.51 | 66 → 12 | 39.88 → 36.74 |
| PGlite | 63 | remove | 383.91 → 79.99 | 66 → 12 | 36.04 → 38.89 |
| PGlite | 63 | archive | 34.56 → 20.72 | 4 → 1 | 34.06 → 34.66 |
| PGlite | 63 | permanent | 148.99 → 142.37 | 21 → 19 | 27.11 → 28.23 |

Raw measurements: [before](performance-before.json), [after](performance-after.json), [controlled before](performance-rtt-before.json), [controlled after](performance-rtt-after.json). Statement counts include reads and writes; transaction batches are tracked separately in the raw JSON.

## Browser verification

24 completed browser cases, both Main Admin and Teacher: all applicable Student list entry points at 63, plus each of four modes at 1. Feedback appears on the next captured animation frame in **10.5–22.9ms** (local Chromium). Desktop 1440×1000 and mobile 390×844 have no horizontal overflow. Two saved-pending reload cases (one per role) automatically verify committed deletion with **zero new mutation requests**.

The QA-only fixture delays HTTP responses by 200/350ms to expose progress and repeat-click behavior; delay is excluded from api_ms. Enrol/Remove show 32/63 during bounded batches. Atomic 63-item Archive/Permanent transactions honestly remain at 0/63 until commit and then end; no fabricated partial deletions. All-success closes the dialog and updates/hides confirmed rows. Tests additionally cover failures, dependency rollback/isolation, uncertain result reads, safe retry, unauthorized access, scoped counters/history, and stale GET/POST responses after newer Archive/Restore.

[Raw browser evidence](browser-evidence.json). Screenshots below use local QA identities only.

- [MAIN_ADMIN-archive-desktop-processing.png](MAIN_ADMIN-archive-desktop-processing.png)
- [MAIN_ADMIN-archive-list-desktop-processing.png](MAIN_ADMIN-archive-list-desktop-processing.png)
- [MAIN_ADMIN-archive-list-mobile-completed.png](MAIN_ADMIN-archive-list-mobile-completed.png)
- [MAIN_ADMIN-archive-list-mobile-selected.png](MAIN_ADMIN-archive-list-mobile-selected.png)
- [MAIN_ADMIN-archive-mobile-completed.png](MAIN_ADMIN-archive-mobile-completed.png)
- [MAIN_ADMIN-archive-mobile-selected.png](MAIN_ADMIN-archive-mobile-selected.png)
- [MAIN_ADMIN-class-list-desktop-processing.png](MAIN_ADMIN-class-list-desktop-processing.png)
- [MAIN_ADMIN-class-list-mobile-completed.png](MAIN_ADMIN-class-list-mobile-completed.png)
- [MAIN_ADMIN-class-list-mobile-selected.png](MAIN_ADMIN-class-list-mobile-selected.png)
- [MAIN_ADMIN-enrol-desktop-processing.png](MAIN_ADMIN-enrol-desktop-processing.png)
- [MAIN_ADMIN-enrol-list-desktop-processing.png](MAIN_ADMIN-enrol-list-desktop-processing.png)
- [MAIN_ADMIN-enrol-list-mobile-completed.png](MAIN_ADMIN-enrol-list-mobile-completed.png)
- [MAIN_ADMIN-enrol-list-mobile-selected.png](MAIN_ADMIN-enrol-list-mobile-selected.png)
- [MAIN_ADMIN-enrol-mobile-completed.png](MAIN_ADMIN-enrol-mobile-completed.png)
- [MAIN_ADMIN-enrol-mobile-selected.png](MAIN_ADMIN-enrol-mobile-selected.png)
- [MAIN_ADMIN-manage-roster-desktop-processing.png](MAIN_ADMIN-manage-roster-desktop-processing.png)
- [MAIN_ADMIN-manage-roster-mobile-completed.png](MAIN_ADMIN-manage-roster-mobile-completed.png)
- [MAIN_ADMIN-manage-roster-mobile-selected.png](MAIN_ADMIN-manage-roster-mobile-selected.png)
- [MAIN_ADMIN-permanent-desktop-processing.png](MAIN_ADMIN-permanent-desktop-processing.png)
- [MAIN_ADMIN-permanent-mobile-completed.png](MAIN_ADMIN-permanent-mobile-completed.png)
- [MAIN_ADMIN-permanent-mobile-selected.png](MAIN_ADMIN-permanent-mobile-selected.png)
- [MAIN_ADMIN-remove-desktop-processing.png](MAIN_ADMIN-remove-desktop-processing.png)
- [MAIN_ADMIN-remove-mobile-completed.png](MAIN_ADMIN-remove-mobile-completed.png)
- [MAIN_ADMIN-remove-mobile-selected.png](MAIN_ADMIN-remove-mobile-selected.png)
- [TEACHER-archive-desktop-processing.png](TEACHER-archive-desktop-processing.png)
- [TEACHER-archive-list-desktop-processing.png](TEACHER-archive-list-desktop-processing.png)
- [TEACHER-archive-list-mobile-completed.png](TEACHER-archive-list-mobile-completed.png)
- [TEACHER-archive-list-mobile-selected.png](TEACHER-archive-list-mobile-selected.png)
- [TEACHER-archive-mobile-completed.png](TEACHER-archive-mobile-completed.png)
- [TEACHER-archive-mobile-selected.png](TEACHER-archive-mobile-selected.png)
- [TEACHER-class-list-desktop-processing.png](TEACHER-class-list-desktop-processing.png)
- [TEACHER-class-list-mobile-completed.png](TEACHER-class-list-mobile-completed.png)
- [TEACHER-class-list-mobile-selected.png](TEACHER-class-list-mobile-selected.png)
- [TEACHER-enrol-desktop-processing.png](TEACHER-enrol-desktop-processing.png)
- [TEACHER-enrol-list-desktop-processing.png](TEACHER-enrol-list-desktop-processing.png)
- [TEACHER-enrol-list-mobile-completed.png](TEACHER-enrol-list-mobile-completed.png)
- [TEACHER-enrol-list-mobile-selected.png](TEACHER-enrol-list-mobile-selected.png)
- [TEACHER-enrol-mobile-completed.png](TEACHER-enrol-mobile-completed.png)
- [TEACHER-enrol-mobile-selected.png](TEACHER-enrol-mobile-selected.png)
- [TEACHER-manage-roster-desktop-processing.png](TEACHER-manage-roster-desktop-processing.png)
- [TEACHER-manage-roster-mobile-completed.png](TEACHER-manage-roster-mobile-completed.png)
- [TEACHER-manage-roster-mobile-selected.png](TEACHER-manage-roster-mobile-selected.png)
- [TEACHER-permanent-desktop-processing.png](TEACHER-permanent-desktop-processing.png)
- [TEACHER-permanent-mobile-completed.png](TEACHER-permanent-mobile-completed.png)
- [TEACHER-permanent-mobile-selected.png](TEACHER-permanent-mobile-selected.png)
- [TEACHER-remove-desktop-processing.png](TEACHER-remove-desktop-processing.png)
- [TEACHER-remove-mobile-completed.png](TEACHER-remove-mobile-completed.png)
- [TEACHER-remove-mobile-selected.png](TEACHER-remove-mobile-selected.png)

## Checks and release boundary

- Complete suite: **1218 passed**, 0 failed/skipped (74.55s), including its build step.
- Separate production build passed. Lint: 0 errors, 2 inherited unused-variable warnings (`editAttendance`, `selectedMeetings`).
- Diff whitespace check and conflict-marker scan passed; source/API/component checks exercised real fixture handlers, not live authentication.
- CI is reported separately on the Draft PR; local success is not CI, staging deployment or real QA. No deploy, merge, migration or real Student mutation occurred.
- Not verified: real PostgreSQL multi-connection/Hyperdrive contention, Worker limits, real network latency, staging login and physical devices. PGlite serializes fixture transactions.

Reproduce the controlled experiment with `node scripts/measure-student-bulk.mjs work/rtt-after.json --after --engine=PGlite --size=63 --latency-ms=5`; copy the script to the clean base worktree and omit `--after` for before. See [implementation report](../../student-bulk-operations.md) for the normal commands and requirements.
