# Multi-Teacher Replacement and schedule-read investigation

## Scope and source baseline

Investigation and isolated source/mock checks on 22 October 2026. Base `28ad0d8e77f2255d940ab7c5fef80af0e6979a43`, fetched from GitHub main. Independent branch `codex/multiteacher-replacement-investigation`. Original working directory/head and authenticated staging sessions preserved. No staging mutations, provider requests, deployment, migration or cleanup in this task. Real multi-browser verification is a ChatGPT Work handoff.

PR #283 (merged into `be8a3e5`) separates app/Attendance read warnings from global action notices and guards aborted app reads. PR #284 (`28ad0d8`) adjusts the corresponding source-shape assertion. Neither establishes that every Zoom Schedule race is fixed, nor explains intermittent provider latency.

Live Notion Current Requirements, Decision Log and QA Evidence Register were readable. Requirements explicitly allow saved Teaching Team members to see/manage all this Class's lessons, while retaining exact responsible Teacher per Weekly Slot/lesson and rejecting outsiders. Latest clarified requirements retain automatic synchronization. The withdrawn cross-account preserve-origin proposal must not be implemented. Applicable acceptance families: RF-01–04, DASH-04, LES, CLS, ZM, TIM, QR, HIS, AUTH; the map does not provide numbered IDs for every family.

## Confirmed source defect and smallest repair

`components/zoom-schedule.tsx` actual `load` callback was compiled and exercised with deferred requests:

1. Start a silent schedule read with an AbortSignal. Abort it, then resolve its dependency with old rows. On base, these rows replace current data and clear its warning. The successful-response guard checked version but not abort state.
2. Start an automatic read. Start a newer authoritative read, let it succeed, then reject the older request. On base, the old catch skips its local error assignment but still throws to `createUpdateRefresh.onError`, which reinstates `Unable to read the latest schedule. Reconnecting will reconcile it.` after the successful read.
3. A current genuine backend failure must retain cached rows, display its real error and reject to automatic retry; accepted recovery must clear the read warning.

Before repair: tests 1/2 FAIL, test 3 PASS. After repair: all three PASS. Add `!signal?.aborted` to successful application and return early for either aborted or superseded failures. No synchronization architecture, polling, timeout, provider error handling, authorization or lifecycle changes. The helper's genuine current errors continue reaching retry. This is a confirmed source-level race, **not proof that either race caused the user's screenshots or transport failures in staging**.

New behavior tests: `tests/zoom-schedule-read-races-runtime.test.mjs`. Existing PR #283 recovery/provider-notice tests remain covered. `tests/zoom-scheduling-board.test.mjs` now expects the strengthened version/abort guard rather than the old source shape.

## State comparison findings

Visual row position is insufficient evidence: Class Detail merges rows by occurrence key, overlays Attendance projections and sorts by attendance state then date. `OPEN` is an Attendance state, distinct from `ACTIVE`, `PENDING`, `BOOKED` or `REPLACED` lesson/booking state. A different Extra or Replacement can legitimately precede another row.

No new exact mismatched staging IDs/states were established in this task. The supplied screenshots are observations, not an identity-matched reproduction. Their root cause remains UNCONFIRMED.

Teacher `submit` persists a PENDING booking and source audit; it must not mark the original REPLACED or mutate Zoom. Successful Admin approval verifies/books the Replacement, then marks its exact source REPLACED. A pending request missing from Class Detail's approved lesson projection alone does not prove failed transport; compare the booking projection and approved lesson projection separately.

## Performance trace and measured evidence

Source path: submit UI lock -> request -> auth -> Class/team/selected Teacher checks -> Calendar capability check -> booking-ID retry/source validation -> exact source eligibility -> account occupancy -> pending booking/source receipt persistence (Teacher), or provider lifecycle/persistence (Admin) -> route publication -> origin schedule reconciliation -> independent peer app/schedule reads. UI remains busy through its post-success schedule read. A reported slow spinner can therefore include both the write and follow-up read; no present evidence allocates a slow sample to either.

Teacher PENDING submission does not call provider booking. Admin direct create and approval can run provider work. Same-account approval uses exact occurrence PATCH/verification; cross-account uses a different create/cleanup lifecycle. Calendar sync is scheduled through waitUntil in the approved lesson path and must not be counted as an awaited booking span without logs.

Historical real staging evidence (from prior report/Notion, not rerun here):

| Sample | API | Other measured evidence |
| --- | ---: | --- |
| Teacher pending Replacement | 548 ms | UI 2534 ms; one submission, HTTP 201 |
| Explicitly authorized same-account approval, SHA `1990f9a` | 3983.404 ms | auth18/occupancy62/preflight87/booking3667/total3834 ms |
| Same approval origin UI | 4177 ms from click | Teacher A4302 ms, Teacher B4744 ms, automatic |
| Earlier same-account HAR | 4182 ms | booking3727 ms |
| Earlier cross-account HAR samples | 25438 / 72021 ms | booking23728 / 66241 ms; different workflow |

The measured approval's click->request was 4.447 ms; TTFB3981.886 ms, download1.518 ms. CF-Ray `a4e2ed69bc7cfd23-SIN`, mutation `5f17d15d-f038-4f1e-aad3-e4bb4885d27b`, 22 Oct04:14:14.866 MYT. Booking was95.6% of measured server total; DB/Zoom/OAuth substage durations unavailable. Do not attribute that aggregate entirely to Zoom or DB. Historical slow samples are uncontrolled and not p50/p95. No distribution statistics are justified.

Previous approved fixture: Class `23dc33c8-ff91-485a-bfcb-2306d331ec93`, Slot A `2da8d60f-1a1c-4dd2-bad8-245389cff80e`, Account1, booking `a6804a5e-476e-4573-92aa-f2bca6729ed3`, Replacement `1fb9d1ed-7f8d-48f5-a568-1a9be6758c8d`, exact source `regular:23dc33c8-ff91-485a-bfcb-2306d331ec93:2da8d60f-1a1c-4dd2-bad8-245389cff80e:2026-10-30`. Prior sample established linked source REPLACED/new Replacement ACTIVE across roles. That older-build PASS is STALE for latest main.

The older sample had one logical invalidation/account; across six open tabs nine immediate reads plus twenty periodic reads, not twenty-nine repeated invalidations. This task finds no evidence justifying removal of fallback or live updates. No new Worker logs were retrieved; their prior access failure and missing timing spans remain unresolved.

## Validation and outcomes

| Scenario | Outcome | Limit |
| --- | --- | --- |
| Aborted success preserves existing schedule/warning | PASS after repair; FAIL on base | Actual callback, mocked dependency |
| Superseded failure cannot recreate recovered warning | PASS after repair; FAIL on base | Actual callback, deferred overlap |
| Current failure retained; recovery clears correct warning | PASS | Automatic retry rejection preserved |
| Existing app recovery preserves provider action notices | PASS | Mock/runtime regression |
| Exact Replacement/slot/account, stale source and outsider guards | PASS | Existing SQLite/PostgreSQL fixtures, mocked provider |
| Existing two-client cross-view commit reconciliation | PASS | Fake sockets/actual callbacks; not real browsers |
| A creates/B observes; B creates/A observes; Admin observes on latest staging | BLOCKED for this source-only pass | Work must execute safe fixture/approved provider stages |
| All seven live views and Retry Schedule authoritative recovery | BLOCKED for this source-only pass | No latest-build browser acceptance claimed |
| Current intermittent 15–50s bottleneck | UNCONFIRMED | No new slow invocation or correlated server logs |

Focused selected suites:88 passed/0 failed. After extending both Teacher directions and the Admin observer, the changed observer/race suites passed39/39. Final updated source-shape assertion plus race tests passed4/4. Lint:0 errors,2 existing unused-variable warnings; changed-file lint passed. Initial expanded tests failed from CRLF-sensitive existing test harness import stripping; re-running with LF working files passed. The tracked semantic diff is only the two loader guards, tests and this report.

`npm test` and separate `npm run build` were attempted; build cannot resolve local missing dependency `qrcode`, so the npm full-suite command did not reach tests. Direct `node --test tests/*.test.mjs`:2121 tests,2111 passed/9 failed/1 skipped,385411 ms. One failure expected the old guard source shape; corrected and revalidated4/4 as above. All other eight failures reproduce against the unmodified base loader with unchanged test files: missing sqlite3 executable, two missing-qrcode module failures, PDF Chinese extraction mismatch, Windows migration-runner process status, missing built animation CSS, and two Windows Vite URL/root failures. No production database/migration is run by these isolated tests. Full suite was not repeated after the assertion-only correction; it is not green. No dependency/source workaround is folded into this repair. Diff and conflict-marker checks passed.

Draft PR: https://github.com/longshao200/brightpath-attendance/pull/285 . Initial repair commit `f05ca39`; final validation/assertion follow-up is in the same branch. CI run39671829418 was in progress when first inspected; no CI PASS claimed. Review/CI and separately authorized real staging QA remain release gates.

## ChatGPT Work handoff and unresolved evidence

1. Verify serving SHA and loaded asset matches the reviewed build; preserve existing A/B/Admin isolation and use an expendable zero-student two-slot Class. No blanket approval for provider mutations follows from prior approval of one exact booking.
2. Capture exact Class/slot/occurrence/source/booking/Teacher/account IDs before each comparison. A submits one valid Replacement, B and Admin leave Class Detail open; distinguish PENDING request from approved lesson. Then reverse direction on a different exact source. Provider-dependent approval requires explicit scope/approval. No duplicate retry/create, unrelated cancellation or historical Attendance modification.
3. Capture click/request/API/origin/peer times independently across Dashboard, Timetable, My Classes, Class Detail, Attendance and Zoom Schedule. Match identity rather than row order; verify outsiders remain forbidden and shared Class access stays allowed.
4. Capture failed schedule status/body/CF-Ray, request start/end, AbortSignal/caller version, superseding reads, websocket close/reconnect/revision, accepted recovery and warning disappearance. Retry Schedule uses the loader and server GET is private/no-store; confirm authoritative response IDs in real browser evidence rather than accepting the label alone.
5. Retrieve correlated existing `brightpath_zoom_approve_timing`, `brightpath_zoom_lifecycle_timing` and `brightpath_zoom_http_timing` plus publication/Calendar logs for a slow invocation. Log DB/OAuth subspans only if absent and separately authorized. Existing timing messages do not themselves prove all entries can be correlated to one mutation.

Smallest recommended fix is the two read-race guards in this PR. Replacement latency, physical transport failures, screenshot state mismatch and original Calendar PENDING completion remain separate investigations. Do not increase timeouts, hide genuine failures, remove provider guards, or redesign synchronization on the available evidence. No merge/deployment performed; real staging/provider acceptance pending.
