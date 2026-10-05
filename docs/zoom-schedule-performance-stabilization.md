# Zoom Schedule performance stabilization audit

## Measured request path

The browser issued one `GET /api/zoom-schedule?weekStart=…` on first render. Account switching was already local and issued no request. Week navigation issued one new schedule GET. Successful schedule mutations issued their mutation request followed by one targeted Zoom Schedule GET; they did not reload the whole application.

The schedule GET performs authentication/authorization and then reads classes, the selected week's lesson instances, booking requests, active teacher names, and eligible replacement sources. No live Zoom provider API is called by this read path. Provider calls remain limited to explicit create, approval, import, status-check, and lifecycle operations.

## Bottleneck found

Inside `scheduleRows`, classes, lessons, and bookings were parallel, but the active-teacher roster was fetched only after all three completed. That added one avoidable database network round trip to every initial load, week change, and post-mutation refresh. The replacement-source query is also relatively expensive because it checks attendance, replacement instances, and open booking reservations; it already runs in parallel with the schedule bundle and remains required for the Replacement workflow.

## Changes and observed behavior

* The teacher-roster read now joins the existing `Promise.all`, reducing the schedule bundle from two sequential database phases to one. The query count is unchanged, but one full database round-trip barrier is removed.
* Provider account identity comes from the application's static account registry immediately. The selector no longer waits for the weekly API response, while the response still returns the same identity for compatibility.
* First load remains one browser schedule request, account switching remains zero requests and preserves the selected week, and each week change remains one request without a page reload.
* Mutations still refresh the targeted schedule endpoint once so cards cannot remain stale. Authorization, account conflict checks, provider identity, and approval state are unchanged.
* Remaining unavoidable latency includes authentication/authorization, the weekly lesson/booking database reads, and the correlated replacement-eligibility query. Provider creation during a create/approval mutation remains intentionally synchronous for lifecycle correctness; it is not part of ordinary rendering.

No authenticated staging session was available during this implementation, so these observations come from source-path instrumentation and automated request-contract tests rather than a claim of real-staging timing.
