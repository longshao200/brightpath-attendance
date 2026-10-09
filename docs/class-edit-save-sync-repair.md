# Class Edit save and provider failure boundary

Regression: `2026 S1/2/3 高中数学`, V2 Weekly Slot, Start Date **11/10/2026 (DD/MM/YYYY)**, Sunday, 10:00–11:00, Zoom Account 2. The API date is `2026-10-11`; its weekday is `0` (Sunday). No weekday calculation change is required.

## Investigation

Base: latest `origin/main`, `acba09073e3fa61674920ad730362e8b75099e31`, verified through GitHub and `git fetch origin main`.

The client sends `POST /api/app` with `action: edit_class`. The server validates access and schedule inputs, commits a transaction containing the Class update and V2 relationships, materializes regular occurrences, defers Calendar sync, then **awaits Zoom reconciliation before returning the save response**. This means provider latency can outlive an already committed save and prevent the client from observing success.

A local run of the original main POST handler with in-memory SQLite and a failing Zoom mock confirmed:

- Class and Weekly Slot were committed with `2026-10-11`, Sunday, 10:00–11:00.
- Zoom Account 2 and the existing mapping/resource identity remained intact.
- The original save response was **HTTP 200**, `ok: true`, `zoomSync: FAILED`.
- `retry_zoom_class_setup` explicitly returns HTTP 502 when reconciliation fails; it has no `error` field, so the generic client fallback can produce `BrightPath request failed (502)`.
- `edit_class` itself does not explicitly emit 502 for a handled Zoom failure. Calendar is deferred and cannot emit that 502 from the save response. A gateway 502 while awaiting Zoom, a separate retry request, or deployment differences remain possible; none is confirmed by the supplied screenshot description.

**BLOCKED: the exact incident request and the incident database commit state.** No Class ID, Network trace, 502 body, runtime logs, staging database credentials, or incident deployment SHA were available. Local evidence is not evidence that the real incident committed. To resolve this later, supply the failing request URL/method/action/status/body and timestamp, Class ID (or read-only database results for the named Class and its Slots), Worker/gateway logs around that time, and deployed commit SHA.

## Repair

`edit_class` now returns the confirmed save result before Zoom I/O: `classSaved: true`, Class ID, saved Class, changed Zoom Slot IDs, and separate provider statuses. The client immediately shows **Class saved**, then calls `POST /api/app` with `action: sync_saved_class_zoom` under the existing Class access guard. That request uses the same reconciler and changed-slot optimization. A provider failure, malformed gateway 502, or network error is caught within the projection boundary and becomes **Class saved. Zoom sync failed. Retry Zoom setup from Class details.** It never resubmits the Class mutation.

Changed V2 Zoom mappings are marked disabled in the original transaction without replacing mapping IDs or external resource IDs. If the browser closes before the projection starts, the existing Class Detail retry remains available. This split is not a durable background queue: automatically completing sync after a closed browser remains unverified. Retry uses the existing workflow.

Calendar remains deferred. A missing Google connection is returned as `NOT_CONNECTED`, with a Settings connection instruction. Pending and failed Calendar statuses are distinct from saving; a failed sync can be retried via Edit Class and Save after reconnecting when needed. Existing authoritative Class Detail status SQL reports persisted Calendar link failures; the client retains that refreshed row instead of overwriting it with the pre-sync save response. A genuine mutation rejection still throws the save error; a server/gateway error without confirmation tells the user to refresh and inspect the saved schedule before retrying.

Logs distinguish `brightpath_class_write_committed`, `brightpath_class_save_stages`, `brightpath_class_projection_result`, and client `brightpath_class_projection_failed`, including operation, path/provider/status where relevant. No provider tokens or request payloads are logged.

Occurrence IDs, Replacement source relations, provider resource identities, reconciliation functions, and Zoom Import workflow are preserved. No database migration is introduced.

## Validation and limits

The regression suite executes the actual POST handler, validation, transaction/relationship SQL and actual regular lesson materializer against in-memory SQLite, with mocked providers. It covers successful save and sync, Zoom HTTP 502 after a saved response, network failure, Calendar failure and missing connection, simultaneous provider failures, transaction rollback, exact Sunday schedule, unchanged Replacement rows and mapping/resource IDs, and access denial for the new projection action.

Validation passed: 62 focused tests, 805 full tests (zero failures/skips), lint (zero errors), build, diff whitespace check and conflict-marker scan. Full tests require SQLite CLI and permission to start local Node child processes. The SQLite CLI was downloaded and unpacked under ignored `work/`; no system installation was made. Lint has six existing warnings and zero errors.

Not verified: production/staging incident identity and commit state; live Zoom/Google behavior, external provider latency, gateway timeout thresholds, real browser end-to-end behavior and actual deployment runtime. All provider work was mocked. No real provider operations, merge, or deployment were performed.
