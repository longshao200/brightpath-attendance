# Replacement approval latency repair

Baseline main: `1f56146472ba36ab5873bf5a754a9f2fd09316cb`, fetched before work.
Branch: `repair/replacement-approve-latency`. PR #287 is included in this baseline.
Current Notion Requirements and Decision Log were fetched read-only; latest
same-account occurrence move, cross-account cleanup/recovery, exact source,
provider verification and Calendar ownership rules remain unchanged.

## Evidence and limits

HAR02/Worker evidence established by the preceding investigation is retained in
[replacement-zoom-sync](../replacement-zoom-sync/README.md): browser Approve
90.251s, blocked 86.572s but queueing only 1.1ms; original handler 28.486s,
booking 24.936s, nested lifecycle 18.946s, combined Zoom HTTP 1.192s. Original
HTTP/3 execution committed, and HTTP/2 replay with the same browser mutation ID
returned the saved BOOKED result without another Zoom mutation. A different
8.993s POST approved another booking; 3.105s was meeting_link.

This establishes a significant non-Zoom server component and a separate transport
recovery interval. It does not isolate every SQL server execution, connection,
OAuth, Worker wrapper or network interval. In particular, HAR blocked is not
86.572s spent waiting for an application queue: server execution happened during
it. HTTP/3-to-HTTP/2 evidence supports recovery/replay, but the exact failure or
fallback trigger needs Chrome NetLog or equivalent transport evidence. No change
here disables HTTP/3 or claims to fix that network delay.

## Confirmed avoidable server overhead

The PostgreSQL adapter creates a short-lived client per statement or batch. A
single statement incurs connect, BEGIN/LOCAL setup, query, COMMIT and close; a
batch retains the same transaction but still awaits each SQL statement. Therefore
application queries and connection scopes are distinct costs.

The V3 path independently queried ownership, restored-source and in-flight state;
each guard separately queried current mapping, active Replacement and frozen
frames; series-lock insert and CAS used separate scopes; publication no-op
UPDATEs locked each frozen team/mapping/audit row individually. The latter still
incurred serial wire calls even inside one batch. The repair:

- Reads independent initial ownership evidence in one short batch. It never holds
  a physical database transaction/connection while awaiting Zoom.
- Includes the exact current-mapping count and active-Replacement exclusion in
  the same guard SELECT as the unchanged frozen-frame/Attendance predicates.
  The current authorization callback still runs at every guard boundary.
- Batches series-lock INSERT and CAS UPDATE together and checks the same CAS
  affected-row count. An occupied lock still blocks.
- Groups publication's no-op row locks by table with ORs of the same full frozen
  row predicates. Every source row remains locked before the unchanged frozen
  evidence check, Attendance exclusion, receipt CAS and atomic publication.
- Runs independent selected-Teacher and Calendar-capability preflight reads
  concurrently; both must succeed before any provider action.

There is no removal of Zoom initial/pre/post verification, locks, CAS, source
frames, approval permissions, account occupancy or durable receipts. Same-account
approval retains three GETs and one occurrence PATCH for a new source; original
and sibling/link checks remain. Cross-account creation/verification and exact
original cleanup retain all provider operations. No schema, migration, backfill,
connection timeout or provider timeout changes.

## Instrumentation and committed-result recovery

PostgreSQL adapter operations now participate in opt-in request-scoped timing on
Zoom Schedule POSTs. Server-Timing and a safe log record connect/begin/query/
commit/rollback/close call counts and cumulative work durations. Query time
includes network and result delivery, not just database engine execution.
Independent scopes can overlap, so cumulative work is not additive wall time.
Existing approval and lifecycle prepare/verify/publish boundaries remain. Deferred
Replacement Calendar sync exits this DB timing context and has its own total
elapsed log; ownership, cleanup, recipients and retry behavior do not change.
Worker notification capture/publication and work outside the route remain outside
these route DB metrics and must be correlated from the existing Worker logs.
No SQL, bind values, connection strings, tokens, links, IDs or provider bodies
enter the new metrics. Async contexts isolate overlapping requests.

The browser previously awaited a single unbounded Approve fetch; only Cancel /
Restore had bounded reconciliation. Approval now uses the existing 60s lifecycle
response deadline and, on network/unreadable/timeout uncertainty, makes one bounded
20s read-only booking_status request. This endpoint is Main Admin only and returns
BOOKED only from the saved BOOKED/provider-ready booking joined to its exact active
Replacement/Class/source linkage. Pending, missing, failed or superseded lessons
return UNCONFIRMED; failures remain explicitly unconfirmed. No automatic Approve
replay or provider operation is performed by this check. Real browser cancellation
and recovery behavior still needs transport QA; this is not a 90s-fix claim.
Normal confirmed/reconciled approvals refresh the schedule without page reload,
even if browser storage signaling is unavailable. Client logs separate request
and reconciliation elapsed time, without IDs. Existing mutation guard prevents
duplicate clicks; authoritative server receipts still handle transport replays.

## Before/after local evidence

[Raw sanitized samples](local-measurements.json) were produced with
`node scripts/measure-replacement-approval.mjs`. Each variant compiles its own
baseline/current route and lifecycle sources, runs real SQL against isolated
SQLite and uses fake Zoom/stubbed Calendar. Fixed synthetic delays are 10ms per
connection scope plus 5ms per application query; three alternating samples per
variant, collected between validation runs with no concurrent suite/build. These
are synthetic timings, not deployed Postgres/Hyperdrive measurements or predictions
for the 28.486s handler.

| Actual handler path | Before scopes / queries | After scopes / queries | Provider calls | Synthetic total median |
| --- | --- | --- | --- | --- |
| New same-account approval | 45 / 80 | 34 / 70 | 4 -> 4 | 1025 -> 723ms |
| Cross-account approval (V3 source lock enabled) | 94 / 169 | 92 / 168 | 10 -> 10 | 1865 -> 1813ms |

Three same-account totals: before 1025/1046/880ms, after 797/722/723ms.
Cross-account: before 1869/1865/1849ms, after 1827/1813/1805ms. Counts and provider
sequences are stable across samples. For the adapter's successful transactions,
application+initialization/COMMIT driver query calls are 170 -> 138 for same-account
approval; connect/close work is additional. These counts exclude the outer Worker
notification wrapper and deferred Calendar work. These fixed-delay samples do not
establish the magnitude of improvement on a real remote database.

Same-account median handler Server-Timing preflight/booking/total is
86.6/901.6/1022.2ms before and 69.2/621.1/721.9ms after. Median nested lifecycle
prepare/verify/publish is 230/198/248ms before and 235/136/160ms after; nested total
743 -> 526ms. Preparation does not improve in these samples. These separately
calculated medians need not add up and are not new staging observations.

The existing receipt-backed lifecycle-only measurement script reports approval
28/63 -> 18/53 scopes/queries. It uses a source pointer left by Soft Cancel/Restore,
so those totals must not be conflated with new-source full-route totals. Regular
Soft Cancel/Restore and Replacement Cancel also retain their behavior with fewer
repeated guard queries/locks.

## Validation and impact

Direct: Zoom approval route, V3 lifecycle SQL, result reconciliation and schedule
refresh. Conditional: shared PostgreSQL timing hook (no protocol change), imported
mappings, both accounts, cross-account source locks, Calendar and committed update
notifications. Protected: Attendance/history/Notes, Extra, recurring siblings,
source/slot/account/meeting identity and server roles. QA IDs LES-02/06/07,
ZM-01/04/05/06/08, RF-01/04, CAL-05, HIS-03.

Tests cover exact identities, changed mappings/permissions/siblings, provider
uncertainty, double clicks, pending and cancelled status checks, network/unreadable
responses and timeout reconciliation without second writes, storage-denied refresh,
round-trip budgets and concurrent safe telemetry. Actual PostgreSQL adapter tests
verify LOCAL settings, parameterized calls, atomic rollback/close and timing hooks.
Publication fault-injection fixtures now explicitly select the publication batch,
rather than the first non-SELECT batch (which can now be series-lock acquisition).

Final validation on the repair:

- Focused lifecycle/account/recovery/refresh/telemetry group: **187/187 PASS**.
- Full `npm test -- --test-concurrency=4 --test-timeout=180000`: **2160/2160 PASS**,
  zero failures/skips (775.628s test phase), including its production build.
- Final separate `npm run build`: PASS.
- Final `npm run lint`: zero errors/two existing unused-variable warnings in
  app/page.tsx and components/zoom-import.tsx.
- `git diff --check` and conflict-marker scan: PASS.
- Local workerd ALS context/exit smoke: PASS using the installed binary's supported
  compatibility date 2026-05-22. Its newer October-date smoke could not start on
  that older binary; target deployed compatibility remains a staging check.

Initial focused runs found the publication fault-injection assumption; corrected
fixtures retain the intended before/after-publication rollback checks. The first
full run was 2159 PASS/1 FAIL: a source-text assertion expected bare COMMIT/ROLLBACK
calls. It now checks the timing wrapper, while actual adapter behavior tests retain
transaction/rollback checks; the final full run above passes. No provider/SQL
behavior failure was reclassified as PASS by changing a business expectation.

## Remaining staging gate

No merge, deployment, migration or live provider write. After review/CI and separate
deployment authorization, record deployed SHA/version, role, Malaysia timestamp and
at least three comparable real approvals. Correlate handler/lifecycle boundaries,
new DB connect/query/transaction metrics, Zoom HTTP, deferred Calendar and outer
notification timings. Compare both accounts/directions, created/imported/shared
multi-slot mappings, same-account and cross-account provider identities and intact
siblings/Attendance/Extra/Calendar recipients. Inject lost/late responses and
publication rollback in an approved test environment; verify BOOKED recovery reads
perform no Zoom mutation, Pending stays unconfirmed and refreshed views agree.
Capture Chrome NetLog for the HTTP/3/HTTP/2 transition; never present local counts,
synthetic timings or a BOOKED badge as real-provider PASS or eradicated 90s latency.
