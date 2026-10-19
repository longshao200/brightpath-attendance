# Z1–Z3 Zoom repair evidence

Baseline main: `ae7d633b0b96a53e0e46a2beac09def4d4080f85` (fetched before edits).
Branch: `repair/z1-z3-zoom-slots-latency`. Notion Current Requirements, Decision
Log, QA Evidence and Change Impact pages were read live on 19 October 2026.
The latest approved Regular Soft Cancel/original-meeting Restore and same-account
Replacement PATCH/back rules remain authoritative; older create-meeting rules
are not reinstated.

## Evidence and root causes

The supplied Teacher HAR contains a successful Regular cancel at 07:24:12 UTC:
58,766 ms total, 58,764 ms waiting for the response. Main Admin approve at
07:27:49 UTC took 85,810 ms total, 85,803 ms waiting. Teacher Replacement cancel
at 07:35:23 UTC was aborted at 60,009 ms with status 0; its HAR contains no
server acknowledgement. This does not prove that the server never received or
committed it. WebSocket lifetimes are not mutation latency.

The error screenshot matches the client's 60-second unconfirmed-outcome branch.
The collapsed console objects do not expose backend stage timings; extension/
Tauri/KaTeX and modal focus warnings do not establish the mutation bottleneck.
Both HAR files and all three supplied screenshots were examined. The video could
not be downloaded because it exceeds the attachment tool's 32 MiB transfer
limit; no claim of having watched it is made. Raw HARs, credentials and meeting
links are not committed.

1. Schedule reads reintroduced hidden Soft Cancelled lessons as
   `ZOOM_RESERVED` rows. Submit/approve and the browser added these to occupancy;
   immediate local cancellation also recreated the hidden reservation. Thus the
   exact cancelled slot remained busy despite the missing card.
2. V3 read snapshots and guard passes opened a separate PostgreSQL connection /
   transaction per row. The adapter performs BEGIN, two SET LOCALs and COMMIT
   for each standalone read. Repeated guards and per-frame publication checks
   compounded this cost. The repair batches snapshot reads, combines frozen
   frame/Attendance predicates, and consolidates publication validation after
   retaining every source row lock. No authorization, provider verification,
   receipt CAS or sibling check is removed.
3. Meeting-link effects depended on a selected row object replaced by every
   polling response. Unchanged selections repeatedly fetched the same link,
   visible in the Teacher HAR. Effects now depend on the account/resource/lesson
   identity and schedule key.

The HAR alone cannot assign the deployed 58.8/85.8 seconds among DB, Zoom and
Calendar phases. The source bottleneck and reduced round trips are verified
locally; deployed stage latency remains unverified. New safe structured timing
logs report prepare, verify and publish phases for real staging follow-up.

## Local comparison

Run `node scripts/measure-zoom-lifecycle-roundtrips.mjs [baseline-ref]` from the
repository root. This invokes the actual baseline and repaired lifecycle service
with identical isolated SQLite fixtures and mocked Zoom. It counts standalone
DB transaction scopes and batches, including application statements inside each
batch; it does not contact PostgreSQL, staging or providers. Authorization is a
fixed allowed callback, so route authentication/Calendar work is excluded.

| Lifecycle | Connection/transaction scopes before → after | Application SQL before → after |
| --- | --- | --- |
| Regular Soft Cancel | 50 → 25 | 74 → 48 |
| Same-account Replacement approval | 82 → 29 | 119 → 64 |
| Replacement cancel / exact Regular recovery | 70 → 25 | 105 → 58 |

These are request-count measurements, not a claim of a staging response-time SLA.

## Result and protected contracts

Soft Cancel releases only the cancelled BrightPath occurrence. Other active
Regulars (including siblings under the same recurring meeting), Extras, booked
Replacements and PENDING bookings retain account conflicts. Restore and Replacement recovery also reject competing PENDING/booked/materialized
or virtual weekly reservations at the original time. No change is made
to account capacity or host/provider verification. The actual Zoom meeting stays
scheduled/joinable and its existing warning remains visible. Restore continues
to verify/reuse the original resource. Same-account Replacement still PATCHes
one exact occurrence and PATCHes it back before the linked Regular is published
ACTIVE. Cross-account and historical provider-deleted recovery retain existing
safe paths.

Both lifecycle clients keep the original 60-second mutation deadline. A timeout,
network failure or unreadable success response triggers only bounded read-only
polls of the exact operation receipt. Only PUBLISHED results whose current
lesson/resource pointer still belongs to that receipt are accepted. Replacement
recovery also checks the linked Regular's current pointer/state. Unknown or
superseded outcomes never replay writes or invent success. Existing generation
receipts, series locks and CAS guard intentional retries; in-flight V3 work is
registered with waitUntil for disconnected clients. This is not a timeout increase.

Existing immediate result callbacks and committed-update notifications refresh
Class Detail, Timetable and Zoom Schedule without page reload. The local Zoom
projection removes the exact cancelled reservation and restores only the exact
linked Regular. Calendar cleanup/sync, permissions, V2 slots, historical
Attendance/Notes, Class Archive/Restore and migrations remain unchanged.

QA: Z1–Z3; LES/ZM/CLS/RF, TIM-01, RF-01/RF-04; conditional CAL-03, QR-01,
HIS-03. Automated evidence uses SQLite/PGlite and mocked providers.

## Validation and handoff

Final focused group: 239/239 PASS, zero failures/skips. Separate build PASS;
lint PASS with two existing unused-variable warnings; diff check and tracked
conflict-marker scan PASS. Full suite: 1,932/1,932 PASS, zero failures/skips. The additional TypeScript check reports 39 existing errors;
an independent worktree at baseline main produces the identical diagnostics
when source line numbers and union-member display order are normalized. No new TypeScript diagnostic was added.

Real staging, real Zoom/Google writes and deployment: NOT RUN. No schema changes,
migration, merge or release. After review and separate staging authorization,
Work must record deployed SHA, role, Kuala Lumpur timestamp and exact provider
identity for Z1 released-slot booking + sibling conflict; Z2 same-account
Teacher request/Admin approve; Z3 Teacher Replacement cancel + exact source
recovery; lost-response safe retry; Calendar cleanup/restore sync; same-tab and
peer-view freshness. Repeat representative timing runs and correlate HAR with
prepare/verify/publish and Calendar logs. The screenshot's unconfirmed request
requires an authoritative deployed receipt/provider check, not a guessed outcome.

Final commands:

- Focused: `node --test --test-concurrency=2 tests/zoom-lifecycle-v3.test.mjs tests/zoom-regular-soft-cancel.test.mjs tests/zoom-repair-reconciliation.test.mjs tests/zoom-recovery-deadline-runtime.test.mjs tests/zoom-schedule-read-performance.test.mjs tests/shared-class-components-runtime.test.mjs tests/my-classes-cross-view-refresh.test.mjs tests/calendar-lifecycle-resync-runtime.test.mjs tests/zoom-lifecycle-repair.test.mjs`
- Full: `npm test -- --test-concurrency=4 --test-timeout=180000`
- Independent build: `npm run build`; lint: `npm run lint`.
- `git diff --check`; tracked conflict-marker scan; real staged diff review.

The managed environment needed a workspace-local native SQLite CLI and native
subprocess support for the repository's SQLite/git checks. No production DB or
provider was used. PR validation CI is separate from these local results; staging
deploy is triggered only on main push or explicit workflow dispatch, neither of
which is part of this task.
