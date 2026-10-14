# Zoom Schedule update performance — 14 October 2026

Base: fetched `origin/main`, `c1bee36`. Production change: only `scheduleRows` in `app/api/zoom-schedule/route.ts`. No component, layout, provider, permission, business-rule, configuration, or schema changes.

## Bottleneck and fix

The schedule bundle already fetched Classes, lessons, bookings, Teachers, and Class Teachers concurrently. However, after that bundle finished, it awaited restored-meeting receipts, then Google Calendar lesson links, then Google Calendar connections. All three depend on the initial rows; none depends on the others. Their sequential database round trips delayed every populated-week GET and the schedule reads used to validate new bookings.

Run those same three reads in one awaited `Promise.all`. The SQL, bindings, authorized Class IDs, restore identity projection, Calendar projection, and response are preserved. Failure in any read still rejects the schedule; no partial success is returned. Query counts remain unchanged. The existing adapter gives each PostgreSQL statement its own client/transaction, so these independent reads can overlap without sharing transaction state. The six initial reads already overlap; this change does not increase the maximum query concurrency in the measured fixture.

There is no cache, response reuse, optimistic success, change to the loading indicator, provider retry, or extra provider request. Mutations and account/week selection retain their existing behavior.

## Conditions and limitations

Local Chromium, the real React ZoomSchedule component and update client, real authenticated route code, migrated SQLite fixtures, and a **fixed 40 ms delay per database statement**. Query execution is measured separately from that delay. Zoom responses are fake and remain local. The browser DOM probe measures response JSON completion to committed calendar DOM, not a production styled-page paint or Core Web Vitals trace. Opening and account/week switching have five samples each; mutation scenarios have one sample each. The same fixture/delay/script is used before and after.

No authenticated staging session, live PostgreSQL connection, or live Zoom credentials were supplied. These results demonstrate removal of sequential read barriers, not measured production/staging latency or live provider speed. PostgreSQL correctness is separately exercised with the migrated PGlite fixture.

The browser harness posts through the real routes and publishes local update notifications to exercise confirmed-save-to-calendar visibility. Fresh Regular restore uses the real provider verification code with fake provider responses. Cancel operations in this shared fixture have provider cleanup stubbed as SKIPPED; their provider timings are therefore not live cleanup measurements. Focused lifecycle tests independently validate actual provider-call contracts, failure handling, and account identity.

## Measurements

Isolated route profiling, three reads per actor (milliseconds, median):

| Weekly API | Before | After | Change | Queries | Zoom provider calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main Admin, populated week | 206.4 | 126.5 | −79.9 / 39% | 13 → 13 | 0 → 0 |
| Teacher, populated week | 245.7 | 164.7 | −81.0 / 33% | 14 → 14 | 0 → 0 |

Browser measurements (milliseconds; opening/navigation medians, mutation single samples):

| Trigger | Before visible | After visible | Before schedule GET | After schedule GET |
| --- | ---: | ---: | ---: | ---: |
| Open / reload Zoom Schedule | 416.4 | 352.6 | 209.4 | 134.7 |
| Select Account 2 | 90.2 | 88.0 | No request | No request |
| Select Account 1 | 54.9 | 58.7 | No request | No request |
| Next week (no materialized lessons) | 330.6 | 293.7 | 168.1 | 130.3 |
| Previous week (populated) | 370.3 | 301.5 | 208.4 | 130.4 |
| Confirmed Regular Cancel | 545.9 | 495.5 | 208.2 | 135.6 |
| Confirmed Regular Restore | 1457.4 | 1345.2 | 213.7 | 134.1 |
| Confirmed Class metadata Edit | 1324.2 | 1237.2 | 212.5 | 135.7 |
| Confirmed Extra Create | 1030.5 | 920.4 | 208.9 | 149.2 |
| Confirmed Extra Cancel | 658.8 | 558.5 | 211.1 | 148.4 |

An empty week has no restore-receipt query, so it removes one 40 ms sequential barrier; populated weeks remove two. Account switching performs no I/O and has no claimed performance improvement. Automation/event scheduling contributes to the account reaction measurements.

SQLite statement execution median is 0.25 ms both before and after; p95 is 0.62 → 0.66 ms. This is a round-trip optimization, not faster SQL execution. Opening DOM commit delay is 31.6 → 34.7 ms; Previous-week delay is 30.0 → 31.3 ms. Rendering is unchanged and is not the dominant measured avoidable delay.

Mutation API durations, before → after: Create 778.1 → 697.0 ms; Regular Cancel 294.0 → 299.5 ms; Regular Restore 1176.5 → 1146.8 ms; metadata Edit 1059.7 → 1042.9 ms; Extra Cancel 395.1 → 365.8 ms. Provider call counts are identical: successful Create and fresh Restore each make three fake provider HTTP calls; failed Create makes two; weekly reads make zero. Measured fake SDK time is 1.15 → 1.35 ms for Create and 6.08 → 4.02 ms for Restore; it is not a live-provider performance result.

The real update subscription produces two schedule GETs on opening and week changes in this connected harness (kickoff plus subscription reconciliation). That pre-existing behavior is unchanged; after each confirmed mutation, this harness observes one targeted schedule GET. The narrow fix removes the measured database barriers without changing notification freshness semantics. Remaining latency includes authentication, replacement-source eligibility reads, provider verification on writes, and React calendar rendering.

## Validation

- Both account projections: Account 1's 09:00 lesson and Account 2's 12:00 lesson; switching accounts issues zero requests.
- Next/Previous, repeated page reloads, retry after HTTP 500, rapid week/account navigation with an intentionally delayed older week: final cards match the selected account and week; old responses cannot replace the final view.
- Confirmed Create, metadata Edit, Cancel, and fresh Regular Restore appear through targeted schedule refresh. Failed Create returns HTTP 502 and adds no card; failed schedule reads show an error and successful retry clears it.
- New gated regression tests prove restore receipts, Calendar links, and Calendar connections start before any completes, compare the full response, and preserve both accounts on SQLite and PostgreSQL. Separate failure tests cover each concurrent read returning HTTP 500 rather than a partial calendar.
- Focused Zoom/Calendar suite: 374 passed, one existing skip; new performance tests: five passed.
- Full suite: **1,374 passed, zero failures/skips**. Build, full lint, `git diff --check`, and anchored conflict-marker scan passed. The first full run lacked the SQLite CLI; installing the CLI locally resolved that environment failure before the complete successful rerun.

## Reproduce

From the repository root after installing locked dependencies and Chromium:

```sh
node scripts/measure-zoom-schedule.mjs before c1bee36
node scripts/measure-zoom-schedule.mjs after
node --test tests/zoom-schedule-read-performance.test.mjs
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if Chromium is elsewhere; the default is `/usr/bin/chromium`. Raw browser/server/query/provider timing evidence and assertions are written to ignored `work/browser-before.json` and `work/browser-after.json`. No staging or external provider is contacted.
