# Zoom retest: latency, mapping and Retry

Source baseline: fetched main `1410afce4c0732c9567b5aa5ace83a2d1978264c` (PRs #257, #258 and #259 merged). Branch `repair/zoom-retest-mapping-latency`. Prior Draft PRs are already merged, so this follow-up requires a new Draft PR. No deploy, migration, real Zoom/Google write or HAR session replay was performed.

Requirements/decisions were read live from the BrightPath Notion Project Brain. This report records evidence, not new business rules. Approved Soft Cancel, exact-source Replacement, Class Model V2, permissions, Calendar ownership and historical Attendance remain protected.

## Deployment versus source

Cloudflare read-only deployment metadata identifies HAR-era staging version `e5e99a3a-c73a-4ef6-8f62-57b8b8004b73`, deployed 19 Oct 2026 at **17:33:01 Malaysia time**. The mutation rays below resolve to that version. A subsequent observed version `b712ec25-cd53-41dd-a978-e559c6e56a3a` was deployed at **18:00:47 Malaysia time**. Neither version includes a Git SHA annotation: **exact deployed Git SHA is unconfirmed**, and neither is this repair branch.

Runtime receipts prove Soft Cancel and same-account Replacement use the original resource and that cancelling Replacement restored its exact Regular. The approvals expose #258's custom Server-Timing phases. Thus those backend behaviors were running; source/merge history alone is not the evidence. Per-request frontend assets and every refresh fix cannot be proven solely from the deployment metadata. #259's email feature is included in this source baseline; its deployed status is outside this investigation.

## Fresh HAR evidence

Both supplied HARs were independently parsed; raw files contain authentication material and are not committed. Snapshot times below are 19 Oct 2026, **Asia/Kuala_Lumpur (UTC+8)**. The Teacher file also contains an invalid 1969 WebSocket timestamp, excluded from timing analysis. Status 101 is a successful upgrade, not an HTTP failure. Status 0 counts do not by themselves prove the server cancelled its work.

| Capture | Entries | Status 0 | 101 | 4xx/5xx | app GET requests / aborted | schedule GET requests / aborted |
| --- | ---: | ---: | ---: | --- | --- | --- |
| Teacher | 86 | 6 | 12 | two 404, no 5xx | 33 / 1 | 32 / 2 |
| Main Admin | 97 | 7 | 12 | none | 28 / 2 | 31 / 1 |

Teacher successful app GET min/median/max: **329 / 6542 / 8478 ms**; schedule **230 / 1447 / 6029 ms**. Main Admin app **587 / 4435 / 9391 ms**; schedule **289 / 2077 / 6152 ms**. These workloads differ from previous captures; comparing total counts across captures is not a controlled before/after benchmark.

| Flow, local timestamp | HAR total ms | Actual runtime phase evidence, ms | Ray |
| --- | ---: | --- | --- |
| Teacher Regular Cancel, 17:39:48 | 50091 | lifecycle prepare 13182, verify 9962, publish 10413, total 33557; update publication 1442 | a4ced1567f618bff-ARN |
| Teacher Replacement Cancel, 17:52:13 | 16063 | prepare 3186, verify 5959, publish 3105, total 12250; publication 692; restored Regular Calendar work completed asynchronously | a4cee386090685c7-HKG |
| Main Admin Extra Approve, 17:38:14 | 17161 | auth 946, occupancy 2790, preflight 2978, provider_flow 2095, publish 3001, total 12767 | a4cecf147aedc40f-WAW |
| Main Admin Extra Approve, 17:42:15 | 2789 | auth 36, occupancy 170, preflight 129, provider_flow 1875, publish 150, total 2413 | a4ced4ecb8caef6e-SIN |
| Main Admin Replacement Approve, 17:48:00 | 53104 | auth 826, occupancy 2671, preflight 4335, booking 42148, total 49980; nested lifecycle prepare 11602, verify 11375, publish 7785, total 30762; publication 2007 | a4cedd578bc40df6-AMS |

Read all Server-Timing header rows; collapsing duplicate names loses the application's phases. HAR total and application total have different boundaries. The unallocated remainder is not labelled Calendar, SQL or Zoom without evidence. Lifecycle verify contains provider reads **and** database/authorization guards; booking includes work outside lifecycle. Existing logs do not isolate every SQL execution or Zoom HTTP call.

The two Extra provider flows are both about two seconds; the slow sample has much slower auth/occupancy/publish too. Observed Worker placement is empty; Hyperdrive points to the Singapore Supabase staging database (`ap-southeast-1`) with caching disabled. Requests reached widely separated PoPs. This supports a connection/round-trip contribution but does **not** prove that geography alone explains every second or that SQL server execution is slow. A fixed, independently verified source inefficiency is three sequential initialization round trips for every adapter transaction, in addition to the query and commit. Prior lifecycle batching still leaves many guarded transaction scopes. No intentional long retry sleep was found in these lifecycle flows. Provider/network delays remain possible.

Additional read-only **retained `pg_stat_statements`** evidence (reset 10 Sep 2026 22:14:06 UTC): 556 query shapes referencing lesson_instances / zoom_booking_requests / class_weekly_slots, 701,622 calls, weighted mean server execution **0.910ms**, median query-shape mean **0.498ms**, highest query-shape mean **53.187ms**, highest retained single execution **949.388ms**; 18 shapes average above 10ms. No SQL text, bind values, sessions or credentials were returned. These are historical, evictable server-side aggregates, not a per-ray trace, and exclude connection establishment, client/proxy round trips and provider HTTP. They support investigating connection/protocol overhead rather than blaming a 16–53s individual SQL execution; they do not allocate every second or establish post-fix latency.

## Link 404 versus screenshot Sync failed

These are **different Classes**, not evidence of an intermittent failure for one meeting:

- Both Teacher 404s target Class B (`f68672db-c4ce-43b7-a3e1-adf06bf21d4b`), slot `e3c1eded-ea63-427b-8058-c03c28994d33`, account 1. One is its Extra at 17:42:40; the other its Regular at 17:49:17. The Teacher's app membership contains only Class A. Schedule exposes B as occupancy with `can_request_booking=0`. The route denies Class access **before any Zoom GET**, returning `meetingUrl:null/status:UNAVAILABLE`. Server denial is correct; the UI unnecessarily requested the private link. The later 3504ms success is Class A Replacement on another occurrence.
- Screenshot Class A is `1822488f-4280-4369-a831-41df839304bd`, slot `5a4b10fc-9974-47ab-8c92-877dc197963a`, account 1, original meeting ending **5340**. Read-only live SQL confirms ownership remains LINKED/MATCHED, same meeting and host, but the slot projection is DISABLED and the topic snapshot differs from the saved Class. Mapping was not erased. The saved slot had also changed from 11:30–15:30 in HAR to 11:30–16:30 in the later read; do not overwrite historical cancelled/replacement rows to match that edit.
- After the HAR capture, saved-Class sync and Retry logs at 17:56–17:58 and 18:03 report `reconcile_shared_slots`, generic `Error`, three provider requests and failure. In that path this is GET original → PATCH original → GET verification, with no meeting POST. A thrown Zoom HTTP error would be `ZoomApiError`; the observed generic error after all three calls narrows failure to post-read verification. **The exact failed field is not recorded in the old logs and remains unconfirmed.** Raw Zoom GET was not obtained. Do not conclude the meeting was deleted or relink it by title/time.

Read-only receipts show SOFT_CANCEL, REPLACE and CANCEL_REPLACEMENT are PUBLISHED on A's same original meeting. Cancel Replacement's before/after frames move 28 Oct back to the exact 29 Oct Regular. No pending receipt needs a blind replay.

An attempted read-only staging import GET using a session Cookie from the HAR was rejected by automatic approval review: HAR analysis authorization does not authorize replay of real session material. It was not executed or retried through another route. Authorized Cloudflare/Supabase connector reads supplied the evidence above. Provider payload inspection remains blocked pending explicit authorization or a fresh approved read-only authenticated handoff.

## Minimal changes

- PostgreSQL initialization sends constant `BEGIN; SET LOCAL search_path ...; SET LOCAL TIME ZONE 'UTC'` as one parameter-free simple query. Single statement operations use **3 rather than 5 driver calls**; a batch of N uses **N+2 rather than N+4**. Transaction pinning, LOCAL scope, query parameterization, rollback, client closure and both existing timeouts are preserved. Actual Hyperdrive/provider wall time after deployment is NOT RUN.
- Occupancy link reads require the existing Main Admin or Class-team capability. Foreign occupancy displays an access explanation, sends no meeting-link request, and does not change server authorization. Authorized Regular links now read the saved host and require the slot pointer to match its ownership meeting before provider verification; wrong-host or stale-pointer reads return UNAVAILABLE without changing mappings. Links retain stable request identity during passive refresh and reverify on reopening.
- Retry has an immediate duplicate-click guard, visible progress/disabled button, inline accessible success/failure, and one authoritative V2 read after either outcome. It no longer sets only legacy local health while leaving stale slot mappings. Only confirmed MATCHED/CREATED/UPDATED outcomes can display success; refresh failure is reported separately.
- Reconciliation of an existing direct slot or name update verifies the saved account/ID/host before PATCH, including resources marked PROVIDER_MISSING. Missing originals fail closed instead of falling into meeting creation. Imports already read the original first. Real independent initial slots and explicit legacy/Class Restore creation rules are preserved.
- A failed read/PATCH no longer manufactures missing/mismatched mapping state or disables an otherwise valid pointer. Class-save-disabled changed slots remain disabled until successful verification. Shared verification retains **all existing checks**; allowlisted mismatch fields, missing-provider/account-denial/rate-limit/unconfirmed reasons now reach safe logs and Retry feedback. This is diagnostic hardening, **not a claim that the real provider mismatch has been corrected**.
- Regular/V3 Replacement Cancel responses add auth/preflight/lifecycle/Calendar-cleanup/total Server-Timing and safe logs. Inner prepare/verify/publish logs remain. Calendar deletion still awaited; source restoration Calendar sync still deferred. No timeout changes, cache of provider links, disabled auto-update, or hidden warnings.

New initial identity GET adds one provider read to pending direct-slot/name reconciliation; imported shared schedule reconciliation remains three requests. Healthy unchanged slots remain skipped. This is an intentional identity check, not a measured latency improvement for Retry.

## Validation and observed effects

Focused regression groups and final full/build results are recorded below. New tests exercise real PostgreSQL LOCAL settings and rollback via PGlite, transient/missing/host failures without mapping loss or POST, imported topic/duration/recurrence/date mismatches without false success, foreign link authorization and Cancel timing headers. Existing tests cover both accounts, SQLite/PostgreSQL, import approval, Soft Cancel/Restore zero Zoom writes, exact Replacement recovery, Calendar and Attendance history.

Real local Chromium `scripts/test-zoom-retry-browser.mjs`: both roles PASS for progress, failure, success, one POST and one authoritative GET per outcome; stale failed V2 badge/Retry disappears after confirmed refresh. Teacher foreign occupancy sends **0 meeting_link requests**. This is an isolated real component/handler replay with mocked Zoom and 350ms injected mutation latency, not staging QA or a measured production speedup.

Real Home browser `scripts/test-zoom-schedule-refresh-browser.mjs --home`: both roles retain 1 app GET, 1 schedule GET, zero aborts during the controlled initial focus/WS triggers; one link across three passive refreshes, second on reopen; sheet/confirmation focus and return pass, zero aria-hidden warnings, CSS1Compat. Staging warning eradication is NOT RUN. Tauri/KaTeX/extension-font warnings were traced in the prior report; this change does not modify extension code or hide application diagnostics.

| Item | Before | After this branch | Evidence limit |
| --- | --- | --- | --- |
| Regular Cancel | 50.1s HAR | staging NOT RUN | Local invariants pass; no claimed time improvement |
| Replacement Cancel/restore | 16.1s HAR, exact source restored | staging NOT RUN | Exact-source and zero-duplicate regressions required |
| Approve | 17.2/2.8/53.1s HAR | staging NOT RUN | DB protocol fixed; full production breakdown remains incomplete |
| Adapter wire calls | 5 per statement; N+4 per batch | 3; N+2 | Actual driver/PGlite test, not network wall time |
| Foreign private link | Two denied requests in Teacher HAR | zero per foreign detail in local browser | Different workloads; not a staging count comparison |
| Retry feedback/read | post(refresh=false), no V2 read | one write + one V2 read, success/failure visible | Both roles, local real UI/handlers |
| Real imported provider mismatch | three-call post-read verification failure | safe reason now observable; cause field NOT YET KNOWN | Do not mark resolved or force mapping ACTIVE |

## Impact and staging handoff

QA: ZM-01/04/08, RF-01/04; protected LES-01/02/05/06/07, ZM-05/06/07, TIM-01, CAL-03/05, HIS-03. Direct consumers: every PostgreSQL operation, Class Detail, Zoom Schedule, retry projection and lifecycle timing. Conditional integrations: Zoom identity/verification and existing Calendar cleanup/sync. No schema or history rewrite, Google ownership change, new email behavior or unrelated refactor.

After separate staging authorization, record actual deployed Git SHA/version, role and Malaysia timestamp. Repeat the five mutation cases with all Server-Timing rows and exact operation receipts; correlate lifecycle logs and SQL/Zoom boundaries. Verify Calendar cleanup and restored-source sync separately, no provider write for Soft Cancel/Restore, same-account occurrence PATCH/back and unchanged recurring siblings. Open/stay/reopen own versus foreign slots and record requests. Reproduce the original Class A sync failure, inspect allowlisted verification fields and authoritative original provider payload before deciding any schedule/mapping repair. For missing/temporary/host mismatch, Retry must retain identity, show its actual outcome, auto-refresh and never create duplicates. Do not treat this local report as staging PASS.

## Local verification record

- Focused lifecycle/import/PostgreSQL/Restore-projection group: **192/192 PASS**, no skips. Additional compatibility group: **99/99 PASS**; final mapping/timing file: **9/9 PASS**. Groups overlap and are not summed.
- Both-role real browser results: [Retry](retry-browser.json), [Home refresh, links and focus](refresh-browser.json). These contain synthetic fixture users, no staging cookies or provider URLs.
- Independent `npm run build`: PASS. Final frozen-source `npm test` (also builds): **1971/1971 PASS**, zero failures/cancellations/skips, 289.1 seconds.
- `npm run lint`: PASS, 0 errors and 2 pre-existing unused-variable warnings (`editAttendance`, `selectedMeetings`).
- Extra `npx tsc --noEmit`: NOT PASS. Isolated exact main has 39 diagnostics; repaired source has 36, with no added file/error-code category. Explicit slot-result typing removes three existing property errors; the remaining errors are outside this repair. This is separate from the required build/test results.
- Earlier full runs exposed source-shape assertions for the previous PROVIDER_MISSING/new-meeting branch and failure-disables-pointer behavior, plus sliced-action fixtures missing the enclosing timing helper. Those tests now assert the requested retained-mapping/reuse behavior, link the real helper, and remain backed by full-handler runtime tests. An exploratory NULL-pointer test was discarded because the real schema requires NOT NULL; no schema change was made. Final counts exclude that invalid fixture.

Reproduction commands (repository root):

```sh
node --test tests/postgres-staging-contract.test.mjs tests/postgres-transaction-roundtrips.test.mjs tests/zoom-retest-mapping-runtime.test.mjs tests/zoom-import-duplicate-provider.test.mjs tests/zoom-access-name-replacement-runtime.test.mjs tests/zoom-lifecycle-v3.test.mjs tests/zoom-regular-soft-cancel.test.mjs tests/zoom-regular-unified-restore.test.mjs tests/zoom-schedule-performance-regression.test.mjs tests/lesson-restore-display-freshness.test.mjs
node --test tests/staging-zoom-slot-regressions.test.mjs tests/zoom-import-create-class-review.test.mjs tests/replacement-substitute-archive-lifecycle.test.mjs tests/zoom-lifecycle-repair.test.mjs tests/cancelled-lesson-display.test.mjs tests/regular-zoom-occurrence-actions.test.mjs tests/zoom-retest-mapping-runtime.test.mjs
node scripts/test-zoom-retry-browser.mjs
node scripts/test-zoom-schedule-refresh-browser.mjs --home
npm test
npm run build
npm run lint
git diff --check
```

Staging/provider writes and this branch's actual end-to-end latency remeasurement: **NOT RUN**. Exact provider verification mismatch field: **BLOCKED/unconfirmed**, pending an approved read-only provider payload inspection. No green mapping or provider success was manufactured to remove the warning.

Final `git diff --check` and tracked/untracked conflict-marker scan: PASS. Latest origin/main remained the baseline SHA at final fetch. No schema or migration files changed. PR/CI and actual commit identity are recorded in the review handoff; this report never substitutes for deployed SHA/provider QA.
