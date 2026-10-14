# BrightPath system performance audit — 14 October 2026

Baseline: freshly fetched `origin/main`, `14ca86c830363ed9e29cc46f86ab7041db9e85ce`. Independent branch: `perf/system-read-latency`. PR #227 is already merged into this baseline; its Zoom Schedule metadata optimization is preserved.

## Requirements and source evidence

Read the BrightPath Notion [architecture/start page](https://app.notion.com/p/3ea8e92e6ba7813d91f9cda32740e79e), [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8), [Decision Log](https://app.notion.com/p/3ea8e92e6ba781148dacd4bd238877ba), [QA Evidence Register](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25), [Development Progress](https://app.notion.com/p/3ea8e92e6ba781d7a676cde56e26d57c), and [regression workflows](https://app.notion.com/p/3ea8e92e6ba781568b66e4fc1da67630). The architecture describes Worker → Hyperdrive → Supabase PostgreSQL; the current repository retains SQLite and PostgreSQL adapters. Older Notion QA statements about Substitute, Zoom Restore reuse, import failures, and Draft status are historical and superseded by later requirements/current source. No live issue is declared resolved by this performance audit.

Protected behavior: stable V2 slots and historical Attendance, saved Teaching Team/actor permissions, confirmed mutation projections, opaque QR identity, permanent-removal receipts and unknown-outcome reconciliation, fresh verified Zoom restores, imported meeting/account identity, and owned Google Calendar projections. No migrations, transaction/write reordering, API fields, markup, styles, labels, or provider synchronization changes.

## Confirmed bottlenecks and production changes

1. `app/api/app/route.ts`: after the base bundle, relationship reads, Calendar links, and Calendar connections occupied three sequential database phases. Calendar metadata depends on already-authorized Class IDs, not on the relationship results. Those same reads now share one awaited read-only phase. Teacher activation/legacy maintenance remains fully awaited before any bundle reads.
2. `lib/zoom-restore-provider.ts`: restore receipts were queried one 64-identity batch at a time. They now run in waves of at most three, retaining the same 64-item parameter limit, query count, input/result order, verification logic, and failure boundary. No provider request is made by this projection.
3. `app/api/reports/pdf/route.ts`: monthly/weekly Class report entity and CLOSED-lesson metadata are independent after authorization/range checks and the attendance read. Execute those two unchanged scoped queries concurrently; Student-specific fallback permission checks and other report paths retain their order.
4. `app/page.tsx`: Class Detail fetched Zoom hosts for non-Zoom and V2 Classes although neither renders the legacy host selector. Fetch only for that existing selector; successful/failing legacy reads and Main Admin permissions are preserved. The visible UI is unchanged.

Successful shared GETs retain their query counts and the existing maximum concurrency of thirteen in this fixture. Receipt reads are capped at three; report metadata peaks at two. Every parallel group remains awaited. A failed read cannot publish a partial dashboard, meeting projection, or PDF. There is no completed-response cache, optimistic success, suppressed loading flag, or additional provider call.

## Measurement method

All results are **local**, not staging/production improvements. Node 24, migrated SQLite, real cookie authentication and route code; seed of twelve Classes, 144 Students, 96 CLOSED sessions and 1,152 historical records, in addition to the existing shared-Class fixture. Inject a fixed 40 ms delay per database statement; record actual SQLite execution separately. Five sequential reads, three XLSX samples, one observation per mutation. API timing ends when the route returns its Response and excludes benchmark assertions/body inspection. Finish deferred fixture work between samples. Before code is loaded from the pinned baseline via `git show`; after uses the branch source.

Chromium uses the real Home/child components, production React, application CSS and 1440×960 viewport, with a fresh fixture for each phase. Three samples for opening, refresh, Class Detail, search and week/account controls; other navigation is a single observation. Browser timing includes automation/event handling and waiting for required confirmed reads plus two animation frames. It is committed-DOM/settlement evidence, not production SSR/bundle/network paint, Lighthouse or Core Web Vitals. The previously unused host listing has an explicitly fake 60 ms provider delay; no Zoom/Google request leaves the local fixtures.

Notion/live deployment, external database plans/network latency, provider OAuth/queue latency, mobile production paint, and React render counts are **UNMEASURED**. DOM mutation counts are recorded but are not claimed to equal React rerenders. Source inspection confirms the unused host setter caused unnecessary state work.

## Performance comparison

The reproducible before/after table and compact per-sample evidence are recorded in `measurements.json`. The table below is generated from the same raw results after both phases complete.

| Workflow / metric / role | Before (ms) | After (ms) | Improvement (%) | Change made |
| --- | ---: | ---: | ---: | --- |
| Dashboard / My Classes / Timetable bootstrap · API · Admin | 378.8 | 203.3 | 46.3% | Overlap Calendar metadata and bounded receipt reads |
| Dashboard refresh · API · Admin | 380.8 | 219.9 | 42.3% | Overlap Calendar metadata and bounded receipt reads |
| Timetable / Dashboard next week · API · Admin | 355.3 | 194.4 | 45.3% | Overlap Calendar metadata and bounded receipt reads |
| Reports class PDF · API · Admin | 235.9 | 189.3 | 19.8% | Concurrent scoped Class/lesson metadata |
| Reports Class weekly PDF · API · Admin | 172 | 135.3 | 21.4% | Concurrent scoped Class/lesson metadata |
| Dashboard / My Classes / Timetable bootstrap · API · Teacher | 480 | 318.1 | 33.7% | Overlap Calendar metadata and bounded receipt reads |
| Dashboard refresh · API · Teacher | 476.6 | 315.7 | 33.8% | Overlap Calendar metadata and bounded receipt reads |
| Timetable / Dashboard next week · API · Teacher | 478.1 | 318.7 | 33.3% | Overlap Calendar metadata and bounded receipt reads |
| Reports class PDF · API · Teacher | 227.6 | 187.4 | 17.7% | Concurrent scoped Class/lesson metadata |
| Reports Class weekly PDF · API · Teacher | 179.4 | 131.4 | 26.7% | Concurrent scoped Class/lesson metadata |
| Dashboard opening · Browser · Admin | 619.4 | 497.2 | 19.7% | Faster shared GET |
| Dashboard focus refresh · Browser · Admin | 433.7 | 260.7 | 39.9% | Faster shared GET |
| Non-Zoom Class Detail settled · Browser · Admin | 259.3 | 191.1 | 26.3% | Remove unused host-list read |
| Timetable Next week · Browser · Admin | 533.4 | 366.9 | 31.2% | Faster shared GET |
| Timetable Previous week · Browser · Admin | 533.9 | 367.1 | 31.2% | Faster shared GET |
| Dashboard opening · Browser · Teacher | 734.2 | 549.9 | 25.1% | Faster shared GET |
| Dashboard focus refresh · Browser · Teacher | 664.5 | 514.2 | 22.6% | Faster shared GET |
| Timetable Next week · Browser · Teacher | 734.2 | 585.2 | 20.3% | Faster shared GET |
| Timetable Previous week · Browser · Teacher | 734 | 583.2 | 20.5% | Faster shared GET |

## Audit coverage and unchanged workflows

- Dashboard, My Classes, Class Detail and Timetable: shared authenticated GET, refresh/week reads, browser navigation, authoritative roster and non-Zoom detail opening measured. Ordinary navigation/search reuse already-authorized bootstrap data; no full document reload was observed. Existing Home version/week in-flight coalescing is retained; reconciliation across distinct authority versions can still issue multiple GETs.
- Create/Edit Class, Weekly Slot add/update/remove: actual route commits, stable IDs and materialization measured on synthetic Classes. Permission checks, transactional batches, save/sync separation, and confirmed-save refresh remain unchanged. Frontend Save reaction is **UNMEASURED**; no improvement is claimed for unchanged writes.
- Students: local search, scoped server search, authoritative roster and enrolment measured. Existing server-confirmed roster/Student projection retained.
- Attendance/QR/Finalize: actual Open, roster, opaque/name validation, check-in, update and Finalize measured; old QR becomes HTTP 410 after closure. Dependent validation/roster writes and finalization remain ordered. Mutation-specific browser reaction is **UNMEASURED**.
- Zoom Schedule: both accounts, load/week reads, local switching and Import listing measured using fake Zoom. The small two-account fixture has a single receipt batch, so the new batching change has no claimed gain there. Imported identity, eligibility guards and provider hydration limits remain intact. Mapping reads still occur after provider hydration to avoid using an older mapping snapshot.
- Replacement/Extra/Cancel and non-Zoom Archive/Restore: actual guarded routes measured on local fixtures. External lifecycle/Calendar adapters are local fixtures; live provider completion and mutation-specific browser reaction are **UNMEASURED**. No dependent lifecycle step was parallelized.
- Substitute: **UNMEASURED** as an active workflow. Current main removed assignment/transfer controls under the later shared-Class rules; existing substitute fields, actual-teacher historical snapshots and permissions are preserved rather than reintroducing a superseded feature.
- Reports: Class/Student/Teacher/current-roster PDF and XLSX timings measured, with scoped Class monthly/weekly reads optimized. Rendering, sorting, historical provenance, month/week rules, names and pagination unchanged. Other report timing differences are noise, not claimed improvements.
- Settings/Teacher scope: actual Calendar status GET and Teacher navigation measured. OAuth actor restrictions and teacher-scoped data remain unchanged. Permanent Remove paths/receipts are deliberately unchanged and covered by the full regression suite.

## Validation and limitations

New tests gate actual metadata queries to prove overlap after protected maintenance; compare the complete authorized payload on SQLite/PostgreSQL; retain denied/unauthenticated access; reject each failed metadata/PDF read; verify 0/1/64/65/192/193/257-row receipt ordering and the three-query cap; reject corrupted receipts; and preserve visible legacy host options and their error fallback. Existing tests cover stale responses, confirmed saves, V2 slots, history, QR, provider failures, archive/restore cycles and permanent-removal reconciliation.

Browser assertions verify late old-week responses cannot replace the selected week, both Zoom account switches issue zero requests, failed refresh preserves confirmed Class data, a fresh retry succeeds, and non-Zoom details render no Zoom host selector. Final validation: **1,403/1,403 full tests passed**, zero failures/skips; **573/573 focused tests passed**, plus the four updated timing-contract checks. Production build passed. Full lint passed with zero errors and two pre-existing unused-variable warnings (`editAttendance`, `selectedMeetings`), left untouched. `git diff --check` and the tracked/new-file anchored conflict-marker scan passed. The first full run identified only a source assertion listing the previous read tuple; it now includes Calendar metadata and retains all phase assertions. New behavioral tests independently verify concurrency and consistency.

Remaining costs: the approximately one-megabyte full bootstrap, correlated history aggregates and JSON/React work; the protected three-write Teacher maintenance batch; required permission/roster/lifecycle checks; distinct realtime reconciliation reads; provider-required synchronization/verification. These were left intact where correctness or reliable evidence did not justify another change.

## Reproduce

```sh
node scripts/measure-system-performance.mjs before --browser
node scripts/measure-system-performance.mjs after --browser
node --test tests/system-read-performance.test.mjs tests/class-detail-host-read-performance.test.mjs
```

Install locked dependencies and a local Chromium first; set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if needed. `PERFORMANCE_BASE_SHA` defaults to the pinned baseline. Raw server/query/browser evidence goes to ignored `work/system-performance/before.json` and `after.json`. Runs must be serial with no concurrent lint/build/test jobs. Staging needs a separate deployed-SHA, authenticated representative-data audit before any real-world speed claim.
