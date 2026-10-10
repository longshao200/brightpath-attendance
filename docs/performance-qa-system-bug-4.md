# Performance QA: ninth System bug 4 item

Functional repair commit: `83c050e472a249d8e984482719ae6b9028d229ec`. PR #196 was externally merged while this audit was running. Performance repair is a separate new Draft PR on `repair/system-bug-4-performance`, from freshly fetched main `1d62425789f484c5c656e80a8e2132a8a435d1e1`; its tree matches the functional baseline.

## Method and limits

Measured before changing application code, then repeated identical scenarios against the same deterministic dataset: 12 QA Classes, 144 Students, 96 CLOSED sessions / 1,152 history records, plus the existing two-slot lifecycle fixture and one QR check-in Student. SQLite executes actual route SQL. API calls are local in-process routes; auth is a fake QA identity. Five sequential API/PDF/enrol samples, three sequential browser refresh samples, one observation for each ordinary navigation/QR action; this is not a stress test.

Browser measurements use actual Home/child components, production React mode and the application CSS in local Chromium at 1440×960. They are fixture-bundle click-to-two-animation-frame / confirmed-result observations, not production bundle, SSR, internet transfer, auth-cookie latency, Lighthouse or Core Web Vitals measurements. Chrome DevTools MCP is unavailable. Initial rendering includes fixture JS/CSS transfer. No real Zoom/Google operations, deployment or external migration was performed.

## Proven bottleneck and change

Overlapping focus/visibility/manual reads of the same data version/week started duplicate whole-app GETs. Older results were correctly discarded but still required API work, roughly 823 KB transfer and JSON parsing. Home now shares only that in-flight request. There is no completed-response cache. Post-save/login versions and new weeks start independent authoritative reads; stale responses/finally cannot overwrite fresh state. Busy, permission checks, failure feedback and retry remain.

The controlled browser scenario injects **200 ms API delay** and fires focus, then visibilitychange 130 ms later. Each role has three samples:

| Role | GETs per sample before → after | Latest confirmed result median before → after |
| --- | --- | --- |
| MAIN_ADMIN | 2,2,2 → 1,1,1 | 942.76 → 433.63 ms |
| TEACHER | 2,2,2 → 1,1,1 | 943.78 → 432.83 ms |

MAIN_ADMIN result samples (ms): before 942.76, 938.27, 980.83; after 433.63, 437.25, 355.25.

TEACHER result samples (ms): before 942.76, 943.78, 965.83; after 343.20, 437.95, 432.83.

This demonstrates less duplicate request/parse/render work in this QA scenario. It does **not** establish a production-wide speedup. API/database/provider implementations were not changed in this performance commit.

## API / database / PDF observations

Route/PDF/enrol rows show five-sample medians. QR and basic Class edit observations are single samples; Restore uses a separate fake-provider fixture. DB columns measure synchronous SQLite execution, excluding remote DB round trips. Sub-millisecond and unchanged-path differences are noise, not claimed improvements.

| Role | Scenario | Before ms | After ms | DB before / after ms | Response bytes (before) |
| --- | --- | ---: | ---: | ---: | ---: |
| MAIN_ADMIN | bootstrap | 16.23 | 15.73 | 7.89 / 7.94 | 822428 |
| MAIN_ADMIN | zoom | 2.46 | 2.65 | 1.58 / 1.59 | 4003 |
| MAIN_ADMIN | class_students | 11.40 | 11.41 | 0.52 / 0.47 | 47135 |
| MAIN_ADMIN | class | 47.01 | 48.04 | 2.24 / 2.30 | 82807 |
| MAIN_ADMIN | student | 75.51 | 84.76 | 2.22 / 2.47 | 416883 |
| MAIN_ADMIN | teacher | 2.80 | 3.66 | 0.37 / 0.51 | 5067 |
| MAIN_ADMIN | enrol_save | 0.61 | 0.67 | 0.28 / 0.33 | — |
| MAIN_ADMIN | class_edit_note | 3.38 | 4.00 | — / — | — |
| TEACHER | bootstrap | 14.28 | 14.63 | 7.62 / 7.98 | 824866 |
| TEACHER | zoom | 2.28 | 2.27 | 1.57 / 1.47 | 4007 |
| TEACHER | class_students | 9.87 | 9.80 | 0.47 / 0.45 | 48178 |
| TEACHER | class | 44.85 | 51.85 | 2.26 / 2.34 | 82807 |
| TEACHER | student | 80.74 | 74.92 | 2.41 / 2.37 | 416883 |
| TEACHER | enrol_save | 0.96 | 0.72 | 0.51 / 0.32 | — |
| TEACHER | class_edit_note | 1.92 | 2.24 | — / — | — |
| Public/QA | qr_session_open | 2.87 | 2.62 | — / — | — |
| Public/QA | qr_public_read | 0.49 | 0.50 | 0.06 / 0.09 | — |
| Public/QA | qr_checkin | 1.13 | 0.81 | 0.18 / 0.23 | — |
| Public/QA | qr_repeat | 0.68 | 0.55 | 0.30 / 0.22 | — |
| Public/QA | teacher_update | 1.55 | 0.73 | 0.82 / 0.33 | — |
| Public/QA | restore_with_fake_calendar | 9.65 | 9.23 | — / — | — |

Calendar Restore fake provider: each request has an explicitly injected **60 ms** delay; before save 9.65 ms / background 261.74 ms; after save 9.23 ms / background 257.21 ms. Both return PENDING, drain all 16 provider requests and end with 16 live events. Deferred work already prevents sync from blocking Restore; this behavior is retained.

## UI coverage and paths left intact

| Role | Navigation/render observation | Before ms | After ms | New requests after |
| --- | --- | ---: | ---: | ---: |
| MAIN_ADMIN | initial_dashboard_render | 340.38 | 330.67 | 1 |
| MAIN_ADMIN | navigate_Students | 273.95 | 289.65 | 0 |
| MAIN_ADMIN | navigate_Classes | 101.27 | 99.89 | 0 |
| MAIN_ADMIN | navigate_Timetable | 116.02 | 118.08 | 0 |
| MAIN_ADMIN | navigate_QR Attendance | 83.11 | 83.29 | 0 |
| MAIN_ADMIN | navigate_Attendance History | 133.82 | 148.36 | 0 |
| MAIN_ADMIN | navigate_Reports | 82.82 | 83.70 | 0 |
| MAIN_ADMIN | navigate_Zoom Schedule | 133.12 | 118.04 | 1 |
| TEACHER | initial_dashboard_render | 315.57 | 298.69 | 1 |
| TEACHER | navigate_Students | 284.85 | 274.23 | 0 |
| TEACHER | navigate_My Classes | 101.63 | 116.11 | 0 |
| TEACHER | navigate_Timetable | 100.20 | 116.73 | 0 |
| TEACHER | navigate_My Attendance | 85.92 | 83.07 | 0 |
| TEACHER | navigate_Attendance History | 148.42 | 149.10 | 0 |
| TEACHER | navigate_Reports | 80.66 | 101.08 | 0 |
| TEACHER | navigate_Zoom Schedule | 133.18 | 133.02 | 1 |
| TEACHER | navigate_Settings | 83.51 | 67.38 | 1 |

All browser observations recorded zero page errors. Ordinary Students/Classes/Timetable/Attendance/History/Reports navigation uses already-authorised bootstrap data without a new full GET. Zoom Schedule makes its own authoritative request; Teacher Calendar Settings reads the connection status. Enrol/corrections project only server-confirmed results; their actual component freshness/busy/error tests remain.

Inspected duplicate reads, whole-app refreshes, parallel base/relationship SQL, response size, materialization triggers, save/sync boundaries, polling and stale-response controls. Bootstrap GET does not materialize lessons or call providers. Teacher activation maintenance still performs its protected database writes. The approximately 823 KB full bootstrap and correlated history/student aggregates remain candidates for a separately measured staging review; reducing their scope now could break Reports/History and roster semantics. No response fields or report permissions were removed.

Open Attendance's sync call is not a provider bottleneck in this implementation: once OPEN is committed, Calendar's historical-identity guard returns SKIPPED; the QR-session observation confirms zero provider calls. Class save/lifecycle work already defers Calendar; cancellation/provider-required operations keep their fail-closed semantics. Zoom's five-second polling already avoids hidden tabs, mutations and overlapping slow reads. Live Attendance's two-second interval checks the clock; it is not a full-app API poll. These safeguards were not weakened. PDF rendering cost is measured above but was not independently proven defective.

## Reproduce and staging follow-up

Run from the repository (Node 22.13+ with SQLite; local Chromium and optional playwright-core):

```sh
node scripts/measure-local-performance.mjs before --browser
node scripts/measure-local-performance.mjs after --browser
```

The baseline is pinned to the functional commit above via local git history; use PERFORMANCE_BASE_SHA for another reviewed SHA. PLAYWRIGHT_MODULE_PATH may point to an installed playwright-core module; Chromium defaults to /usr/bin/chromium. Raw measurements are written to ignored work/performance-qa/before.json and after.json. No staging credentials are read or required.

Still unmeasured: staging mobile/desktop cold-load paint/interaction metrics, real network/Hyperdrive/query plans, deployment bundle/SSR/auth timing, real provider OAuth/request/queue latency, sync rate limits and late task failures. Collect sanitized request IDs, deployed SHA, route Server-Timing, existing mutation/provider/deferred timing logs, response sizes and accepted refresh timing with representative authorised QA data. Correlate these in one combined staging QA round after the repair is ready; do not claim local mock latency is actual Google/Zoom latency. No load test is required.

Regression checks exercise actual Home load behavior: coalescing only in-flight equivalent reads, no completed cache, visible failure/fresh retry, post-save version isolation, stale 401/finally protection and week changes. Existing enrol/session/finalization tests still verify authoritative shared-view updates.

Final combined validation: focused **94/94**, full npm test **933/933** (including build), standalone build passed, lint **0 errors / 6 pre-existing warnings**, diff and conflict scan passed; no skips.
