# Replacement booking: confirm original Zoom cancellation

## Baseline and requirements

Repair branch: `repair/zoom-replacement-original-cleanup`. Successfully fetched `origin/main`; exact base: `9a27672abfbb2b0e2e20310b6c64bfe8b4858101`, including merged PR #236. Its imported shared-series mappings are preserved.

Read the latest relevant October 16 requirements and QA records before implementation:

- [BrightPath requirements](https://www.notion.so/3ea8e92e6ba781d6811df85729bf7aa8)
- [BrightPath QA](https://www.notion.so/3ea8e92e6ba7818fae93d79a695b1f25)

Scope is only the confirmed Replacement booking source-cleanup gap. Historical real provider resources were not inspected or modified.

## Confirmed root cause

On this base, both Main Admin direct-create and approval of a Teacher's PENDING Replacement call `createOrVerifyZoomBookingMeeting`, then publish the Replacement and set the original `lesson_instances` row to REPLACED. Neither path calls the source occurrence-cancellation service. The provider's original recurring occurrence therefore remains active despite the local REPLACED status.

Before modification, two local route/SDK/SQLite reproductions returned BOOKED with one Replacement POST, zero DELETE requests, and the unchanged original occurrence still present. The later approved Cancel Replacement workflow correctly creates a fresh Regular one-off; together, these steps leave the old occurrence and fresh one-off active for the original date. This confirms the source-flow gap, without claiming the reported real Zoom rows have been independently identified.

## Repair and durable safety

Both booking paths use `bookZoomReplacement`. Teacher PENDING submission performs no provider action.

The service freezes the exact booking mutation, original lesson ID/Class/stable Weekly Slot/date/time, original account/meeting/host, source receipt, and mapping rows. It reads the exact saved account's provider resource before any creation. A recurring original must supply an actual occurrence list and the matching occurrence identity/duration. A restored one-off must match its existing VERIFIED ownership receipt and exact schedule.

Creation reuses the existing durable fresh-meeting service, isolated under `zoom-replacement-provider:<bookingId>` and entity ZOOM_BOOKING. This preserves its CAS, unique agenda marker, account/host identity and unknown-POST reconciliation. It does not change Regular Restore's fresh verified meeting rule. A known standby provider ID stays attached to the PENDING booking even if a subsequent source guard fails; an unknown POST retains its creation receipt and cannot blindly POST again.

A separate `zoom-replacement-booking:<bookingId>` receipt progresses through PREPARED → MEETING_VERIFIED → CANCELLING_SOURCE → SOURCE_CONFIRMED → PUBLISHED. Recurring cleanup uses the existing `removeZoomClassOccurrence` service with the frozen account/meeting/host/occurrence and a repeated source guard. It sends only `DELETE /meetings/<id>?occurrence_id=<exact-id>`. Restored one-off cleanup uses the existing `cancelRestoredZoomProvider` service with a guard immediately before DELETE. No whole recurring series is deleted or recreated.

Publication additionally reads provider absence, re-verifies the Replacement, and checks source eligibility. Missing occurrence-list evidence and ambiguous provider errors fail closed. Unknown deletion outcomes retain CANCELLING_SOURCE and reconcile absence; an interrupted attempt can become retryable only after bounded provider operations expire and the frozen resource is authoritatively still present. A failed attempt returns HTTP 502 / ZOOM_REPLACEMENT_INCOMPLETE with PENDING and bookingSaved, retaining the exact receipts and known meeting ID.

Database publication is one transaction. Source snapshots, saved account/meeting, selected active team member and protected Attendance are checked under row locks/transaction guards before changing original status, inserting the linked Replacement, setting BOOKED and publishing the receipt. Failed publication rolls back and retries the same provider identities. Successful lost-COMMIT responses resolve the saved receipt. Repeated completed approvals return the same lesson rather than booking again. An irreconcilable source or identity change remains incomplete for review; this repair does not automatically delete its recorded standby resource.

## Behavior regression evidence

`tests/zoom-replacement-original-cleanup.test.mjs` adds 42 behavior cases. The main 16-case matrix uses real route/database/SDK services across SQLite and PostgreSQL-compatible PGlite, Created/Imported shared multi-day Classes, accounts 1/2, and direct/approval paths (Fixed/Team assignment). Assertions compare exact account-qualified resources and HTTP requests, not UI card counts.

| Stage | Provider meeting POSTs since fixture setup | Exact DELETEs | Provider result |
| --- | ---: | --- | --- |
| Teacher PENDING | 0 | 0 | Original remains active |
| Successful booking | 1 | One original occurrence, or its owned restored one-off | Original target absent; recurring siblings unchanged |
| Repeated/concurrent booking and approval | 1 total | One successful original target deletion | One linked Replacement row |
| Lost POST/DELETE response then safe retry | 1 total | One original target deletion | Same durable booking and provider identity |
| Cancel booked Replacement | 2 total | Original target plus exact Replacement one-off | One fresh verified Regular; old original target absent |

An explicit provider rejection can require another attempt to DELETE the same frozen target; no additional meeting POST occurs. Unknown DELETE plus unavailable verification remains incomplete, then finishes by reading absence without a second DELETE. Source mapping, Weekly Slot, source identity or Attendance changes block deletion/publication and retain owned provider work. Other tests exercise restored originals, missing occurrence evidence, changed account during unknown creation, externally deleted standby Replacement, database rollback, late Attendance and lost COMMIT response. Matrix assertions preserve original lesson IDs, sibling lessons, Attendance history and Calendar link rows.

Updated older provider fixtures supply authoritative source occurrences and execute the real lifecycle. Their Calendar-schema checks still reject before all provider I/O. One source-order assertion now specifically locates the BOOKED UPDATE after verification, allowing the earlier idempotent completed-booking SELECT.

## Validation and real QA

Final validation: **159/159 focused tests PASS; 1,800/1,800 full tests PASS**, with zero failures, cancellations or skips. The production build executed by `npm test` passed. Lint passed with zero errors and the two existing unused-variable warnings in `app/page.tsx` and `components/zoom-import.tsx`. `git diff --check` and the source/test/docs conflict-marker scan passed. Latest remote main still matched the recorded base after validation. Commands:

```sh
PATH="$PWD/work/test-bin:$PATH" npm test
npm run lint -- --ignore-pattern work
git diff --check
```

The PATH entry provides the genuine local SQLite CLI. Test child-process transport/native workerd require local sandbox networking. All Zoom/Calendar calls in tests are mocks; no real provider writes, migrations, merge or deployment were used.

Remaining authorized-environment QA after review/release approval: identify exact account-qualified real original/Replacement meetings and occurrence IDs; book on both accounts and both paths; confirm only the selected occurrence disappears from Zoom, siblings remain, then cancel Replacement and confirm one fresh Regular. Verify imported shared weekdays, retries, Teacher PENDING, Attendance/history and Calendar presentation. This branch does not clean up historical real duplicates or establish the account-qualified identity of the user's reported rows.
