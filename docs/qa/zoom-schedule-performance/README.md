# Zoom Schedule refresh and approval performance repair

Source baseline: fetched main `80c4fbdf1cb5daee30716aac00b10f908a8bf17e` (merged PR #257).
Branch: `repair/zoom-schedule-refresh-approve`. No deployment, migration, real
Zoom/Google mutation, or real staging QA was performed.

Latest Notion requirements, decisions, QA register and impact map were read live
on 19 October 2026. Regular Soft Cancel does not modify Zoom; Restore reuses the
original meeting; same-account Replacement moves only the original occurrence
and cancellation recovers its exact linked Regular. These rules are retained.

## Evidence and limits

The new Main Admin 02 HAR was parsed locally: 102 requests, including 40 app
GETs, 48 schedule GETs, 13 WebSocket 101 handshakes and one approve POST. There
are 38 aborted reads (19 of each GET endpoint), no HTTP 4xx/5xx. Successful app
GETs: median 2,853ms, maximum 8,886ms; schedule GETs: median 4,629ms, maximum
7,314ms. The successful approve took 15,615ms, almost entirely waiting for the
server (15,612ms). Its booking is **EXTRA**, not Replacement. The class has a
saved Zoom mapping. There are no meeting_link POSTs in this Admin capture.
The HAR has no phase breakdown proving how much time was SQL vs Zoom.

The added Teacher HAR exceeds the download tool's 32MiB transfer ceiling and
could not be independently parsed. User-confirmed evidence: 490 requests, 55
aborts, no 4xx/5xx, app 6–9.5s, schedule 4.5–7.2s, 59 meeting_link requests at
5.9–7.2s, 72 WebSocket 101 records. Those numbers are not new-code measurements.
The earlier available Teacher HAR and console captures predate the merged fix;
the added capture's deployed SHA is unknown. Raw HARs and credentials are not
committed. A compressed HAR would allow the outstanding per-entry analysis.

The console video includes DevTools-generated explanations; these are evidence,
not implementation instructions. The font URL is from a Chrome extension. No
Tauri/KaTeX/Translator import or dependency was found in application source.
Both local browser roles use standards mode (`CSS1Compat`). The live warning
scripts' full initiator chains and the live document mode remain unverified;
no fake Tauri metadata, warning suppression, or unrelated rendering change was
introduced.

## Findings and changes

| Flow | Finding | Result / remaining limit |
| --- | --- | --- |
| Opening / Updating, both roles | Passive focus/visible/fallback/unchanged reconnect checks invalidated versions and aborted useful reads. Repeated requests caused by this behavior are reproducible on main. | Passive checks share covered in-flight scopes. An uncovered scope queues one trailing read. Schedule initial/polling/peer reads share the same week/version promise. Mutations, notifications, gaps, and changed reconnect cursors still fence stale snapshots. Failed reads still retry. |
| Schedule backend | Each eligible future Regular performed another full source-eligibility query (N+1), including imported/shared mappings. The PostgreSQL adapter opens a transaction/connection scope per standalone read. | Identical eligibility predicates run in sets of at most 64 IDs (68 bindings). Teacher/class filtering, original IDs, open/finalized Attendance checks, pending/live Replacement exclusions and mapping checks remain. No provider calls on board GET. |
| Extra Approve / Import from Zoom | Occupancy loaded Calendar display metadata, active Teacher lists and team labels irrelevant to conflicts; two schema probes each opened a database scope. | Approve skips four display-only queries; schema probes share one read-only batch. All conflict, current-team rechecks, claim/CAS, Zoom host/create/GET verification and publication/Calendar behavior remain. Actual imported-class fixtures test both accounts and both database adapters. Real 15.6s phase attribution still requires staging evidence. |
| Slot detail / meeting link | PR #257 already changed effect dependencies from refreshed row objects to stable occurrence/resource/schedule identity. | Verified unchanged: one link request while three passive refreshes replace rows; reopening verifies again. No new link cache, skipped provider verification, or reimplementation of the previous fix. Actual single-link staging latency remains unmeasured. |
| WebSocket / fallback | 101 is a successful upgrade. Leases, hidden/visible transitions and reconnections produce ready events; handshake counts alone do not establish a server fault. | Existing 55s renewal / 60s authentication lease, disconnected retry, 30s safety reconciliation and disconnected 5s schedule polling remain. Same cursor is passive; changed cursor or missed-change gap remains authoritative. No server WebSocket code changed. Live disconnect causes remain unverified. |
| Radix focus | Imperative Sheet / nested confirmation had no single Trigger to restore. Browser replay proved Back and detail close did not return focus on main. | Remember/release the focused origin before hiding the old layer; focus the Sheet; restore Back to its cancel button and close to the slot, with a visible board fallback. Never focus a hidden layer. Both roles pass real Chromium checks. The exact attached Chrome warning did not reproduce in the minimal baseline harness, so warning eradication in staging is unverified. |
| `/api/app` server time | Client churn is proven; this route already has server phase timings and parallel V2 relationship reads. | Duplicate/aborted reads reduced locally. No app SQL change, index/pool reconfiguration or staging latency claim; residual database/network time remains to be measured. |

Schedule GET now exposes safe `Server-Timing` auth/schedule/sources/total.
Successful approval exposes auth/preflight/occupancy/provider_flow/publish/total
(or a combined Replacement booking phase), plus a numeric structured timing log.
`provider_flow` includes service-local DB work as well as Zoom; it is not claimed
to be pure Zoom wire time. No meeting links, credentials or identities are logged.

## Before / after on identical local fixtures

Sanitized measurements: [local-measurements.json](local-measurements.json).
These are separate from the uploaded session HARs and do not predict live SLAs.

Real Home + Schedule + Radix + local API routes, six focus events 100ms apart
plus WebSocket ready, with a controlled 800ms delay on GETs (single replay per
role). Reported opening time ends when the first slot is visible:

| Role | App GETs / aborts | Schedule GETs / aborts | Open main → repair |
| --- | --- | --- | --- |
| Main Admin | 6 / 5 → 1 / 0 | 8 / 6 → 1 / 0 | 1,989 → 933ms |
| Teacher | 6 / 5 → 1 / 0 | 8 / 6 → 1 / 0 | 2,015 → 842ms |

Both versions make 1 meeting_link call during three further refreshes and 2
total after close/reopen. Both open with focus inside the Sheet and confirmation;
Back / detail close restoration changes from false/false to true/true. Neither
minimal harness emitted the attached aria-hidden warning. The test checks actual
focus, rather than suppressing console output.

Actual local SQLite routes, 31 eligible source rows, three samples each, no
injected database latency:

| Flow | SQL statements / database scopes main → repair | Median ms main → repair |
| --- | --- | --- |
| Schedule, Main Admin | 42 / 42 → 12 / 12 | 35 → 15 |
| Schedule, Teacher | 43 / 43 → 13 / 13 | 58 → 3 |
| Imported Extra Approve, first invocation | 20 / 19 → 16 / 14 | See three-invocation median below |
| Imported Extra Approve, warm invocations | 18 / 17 → 14 / 12 | 6 → 4 across all three invocations |

Approve retains three mocked Zoom business API requests: GET host, POST meeting,
GET verified meeting (OAuth token traffic is not included in this count). Source
outputs remain 31 rows. SQL timings at this scale are noisy; query/scope counts
are the stronger evidence. Connection/transaction counts here follow the adapter
contract, not measured live Hyperdrive connections.

Previous lifecycle behavior was independently replayed against merged main;
service-level connection scopes / SQL are identical before and after this repair:
Regular Soft Cancel 25 / 48; Regular Restore 26 / 50; same-account Replacement
Approve 29 / 64; Replacement Cancel 25 / 58. Those measurements exclude route
auth and Calendar work. The original pre-PR257 comparison remains in
[the first-round report](../zoom-z1-z3/README.md); it is not a staging timing test.

Reproduce from the repository root:

```sh
node scripts/measure-zoom-schedule-performance.mjs
node scripts/measure-zoom-schedule-performance.mjs --root=/absolute/main-worktree
node scripts/measure-zoom-lifecycle-roundtrips.mjs 80c4fbdf1cb5daee30716aac00b10f908a8bf17e
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node scripts/test-zoom-schedule-refresh-browser.mjs --home
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node scripts/test-zoom-schedule-refresh-browser.mjs --home --root=/absolute/main-worktree --baseline
```

The worktree needs installed dependencies. The browser harness denies external
requests, uses isolated authenticated fixture users and mocked Zoom, and shims
an unused report-worker asset URL and Calendar connection endpoint. This does
not verify a production build's assets, real WebSocket lease behavior, real
Calendar delivery, or staging provider latency.

## Regression scope and validation

Applicable QA: ZM-01/04/08, RF-01/04; protected LES-01/05, LES-02/06/07,
ZM-05/06/07, TIM-01, CAL-05, HIS-03. The change touches refresh coordination,
schedule projection reads, approval preflight, and focus only. No schema,
permission, Class V2, historical Attendance/Notes, Zoom lifecycle service, or
Calendar ownership change. Real provider rules remain covered by mocked-provider
regressions and must still be verified after an authorized staging deployment.

Focused lifecycle/refresh/import group: 77/77 PASS; additional focused groups:
62/62, 50/50 and 26/26 PASS (overlapping groups, do not sum). The browser checks
pass for both Main Admin and Teacher. Legacy source-shape
assertions were updated for shared promises, bounded ID queries and the
approval metadata flag; extracted non-DOM booking fixtures stub focus only,
while real Chromium verifies focus behavior.

Final full suite: **1,944/1,944 PASS**, zero failures/skips. Explicit build PASS;
lint PASS with two existing unused-variable warnings; `git diff --check` and
tracked/untracked conflict-marker scan PASS. Main remained at the baseline SHA
after a second fetch. The optional TypeScript check has 39 existing errors on
both this branch and an independent latest-main worktree; normalized diagnostics
are identical (line coordinates and union display order ignored). The final row
type annotation produces byte-identical transpiled runtime JavaScript.
Staging before/after HAR, real Zoom/Google QA, exact live warning verification:
**NOT RUN**. The server-side portion of the observed approve/GET/link latency
must not be called resolved until deployed-SHA evidence confirms it. This branch
is for Draft PR review only.
