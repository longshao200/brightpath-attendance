# Replacement Zoom synchronization repair

Baseline: `origin/main` fetched and verified at `0b9a0dff5ef77107cb5ff27b85bd1044f5eb3888`.
Branch: `repair/replacement-zoom-sync`. Current Requirements, Decision Log, QA Evidence
and Change Impact Notion pages were read live on 22 October 2026. Later decisions
supersede older delete/fresh-recovery rules for same-account Replacement.

## Confirmed source defect and repair

A Teacher can request account 2 and Main Admin can approve on the original
account 1 (and vice versa). Same-account approval correctly PATCHed the original
resource, but publication saved only its meeting ID/kind, leaving the booking's
requested account unchanged. The result reported BOOKED with an inconsistent
account/meeting pair. Both account directions fail the new real-route regression
on unmodified main, in SQLite and PostgreSQL. This can affect downstream account
labels, occupancy and consumers using the booking identity even though receipt
projections know the actual resource.

Publication now saves the verified account with its meeting ID in the existing
atomic transaction. In-flight same-account receipts reject account switching
before routing into legacy cross-account code. Existing guards already prevented
creation in the tested uncertain-PATCH case; the new check makes that invariant
explicit at the routing boundary. No backfill of already-published bookings is
attempted: historical inconsistencies need separately authorized reconciliation.

The helper also resolved the original resource before the executor resolved it
again. Routing now uses saved account ownership; the executor still resolves and
verifies the exact mapping/resource, and the state machine retains fresh pre-write
and post-write GETs. For a new source without a pointer this removes one meeting
GET (4 to 3) and repeated mapping queries. The existing measurement script on an
already receipt-backed source measures approval scopes/queries 29/64 to 28/63;
Regular Soft Cancel 25/48, Restore 26/50 and Replacement Cancel 25/58 are unchanged.
These are local synthetic counts, not deployed latency measurements. No timeout,
provider verification, lock, attendance guard or retry deadline was increased or
removed. HAR02 and four screenshots were subsequently supplied and independently examined.
Read-only staging rows and matching Worker logs were also obtained below. No
current raw Zoom payload was obtained; no live provider write was attempted.

## Reported October 26/30 booking: read-only runtime evidence

The staging database has exactly one matching Replacement on October 26,
08:00–12:00, linked to October 30, 08:30–12:30. Its identity is:

| Identity | Saved value |
| --- | --- |
| Class | 5c8e5df6-6d28-45d9-b958-18eee456ed5e |
| Weekly Slot | 3a6eab3b-c792-4b2f-9697-e3d1b94d1c35 |
| Original | regular:5c8e5df6-6d28-45d9-b958-18eee456ed5e:3a6eab3b-c792-4b2f-9697-e3d1b94d1c35:2026-10-30 |
| Replacement | 6f37e246-bc06-4a8f-906d-512e40a3b4b4 |
| Booking | 78c34845-bf11-4ff1-a290-0d33b49f6543 |
| Account / meeting | ZOOM_ACCOUNT_1 / 83291629782 |
| Provider occurrence | 1793320200000 (same before/verified after) |

The booking is BOOKED/RECURRING, Regular REPLACED, Replacement ACTIVE, mapping
LINKED/MATCHED and slot pointer ACTIVE. Its PUBLISHED REPLACE receipt records the
move to October 26 with duration 240 minutes and unchanged account/meeting/host.
The source and Replacement resource pointers refer to this exact receipt. Thus
this particular booking does **not** exhibit the account-publication defect fixed
above. Do not attribute the desktop screenshot mismatch to that defect.

Matching approval logs are independently tied to the Replacement by the same
request's Calendar success log containing its exact lesson ID. Worker version
235c78ea-0f48-4e43-998b-0445d31e8120; ray a4e6449dbfbc6fb7; request
36266cf1cd875754ed4f06a093ea62a8; HTTP 200, HTTP/3, CDG. Exact deployed Git SHA
was not independently established. Sanitized events are in
[approval-server-events.json](approval-server-events.json); request headers,
IP/location details, cookies and meeting links are omitted.

| Timing boundary | Observed milliseconds |
| --- | ---: |
| Approval handler total | 28486 |
| Occupancy | 492 |
| Preflight | 2566 |
| Booking flow | 24936 |
| Nested lifecycle prepare / verify / publish | 6610 / 6411 / 5925 |
| Nested lifecycle total | 18946 |
| Zoom meeting GETs | 244 / 224 / 209 / 217 |
| Zoom occurrence PATCH (204) | 298 |
| Total logged Zoom meeting HTTP | 1192 |
| Update notification publication, 2 recipients, 0 failures | 631 |
| Calendar provider-attempt -> mapping-saved success log gap | 995 |
| Total Worker wall time, including deferred work | 35259 |
| Worker CPU | 245 |

The handler finishes at 13:58:33.079 MYT on October 22. Calendar provider attempt
is logged at 13:58:37.440 and success at 13:58:38.435. It is deferred, not an
awaited Calendar API call in the approval critical path. Its log gap includes
provider response and mapping-save work, not pure Google HTTP time. Auth is
redacted by the log service; approximately 492ms is the rounded remainder of the
handler phases, not an independently readable auth field. Database-only time is
not logged separately: lifecycle verify includes guards, preparation includes
provider lookup, and the non-Zoom remainder includes SQL/connection/token/other
application overhead. CDG execution against Singapore staging Postgres supports
investigating round-trip costs; it does not prove exact SQL or network time.

HAR02 contains 26 entries. Sanitized selected fields and a source SHA-256 are in
[har02-summary.json](har02-summary.json). Raw HAR is excluded because it contains
session material and meeting links. The two websocket entries with invalid 1969
start timestamps are excluded from elapsed-time calculations.

| HAR entry / action | Browser total | Blocked | Wait | Result |
| --- | ---: | ---: | ---: | --- |
| 5 / approve another booking (4b1466fd-ceed-48cc-bafc-405f8502d562) | 8993.184ms | 1.660ms | 8989.968ms | 200, handler total 7296ms |
| 14 / approve exact October 26 Replacement | **90251.308ms** | **86572.220ms** | **3677.954ms** | 200, BOOKED, retried true |
| 20 / meeting_link for that Replacement | 3104.534ms | 2.120ms | 3101.075ms | 200, AVAILABLE |

Entry 14 starts 13:58:03.072 MYT. It is definitely Approve for booking
78c34845-bf11-4ff1-a290-0d33b49f6543 on account 1, ending at 13:59:33.323.
Its returned ray is a4e646bace669e48-CDG, a later invocation with HTTP/2,
4442ms Worker wall time and the same mutation ID
ab815237-dea3-40b9-bb09-c852ca3bcf69/content length 109 as the original HTTP/3
approval ray a4e6449dbfbc6fb7. Its response says retried true and has no normal
approval Server-Timing because the route returns the already-BOOKED result.
The replay's two retained logs are invocation and update publication; there are
no Zoom HTTP/lifecycle mutation logs. One browser fetch therefore reached the
server twice; the first committed and the later replay reconciled that result.

The 86.572s HAR blocked field is **not application queueing or 86.572s before
any server execution**: the first invocation started during it and completed the
28.486s handler. Chrome reports only 1.1ms in `_blocked_queueing`. The final
connection is HTTP/2 after earlier HTTP/3 traffic; the original correlated
invocation was HTTP/3. This supports transport recovery/replay. The exact network
failure/fallback reason and allocation of the browser's residual blocked interval
require Chrome NetLog; HAR alone cannot prove QUIC failure, connection exhaustion,
proxy behavior or why the first response was not delivered. No app-level approval
retry loop or second click is evidenced; current review has a synchronous mutation
guard and one fetch. No timeout increase or speculative connection-limit fix.

Schedule GET entries 8 and 11 end with status 0 after 1.759s and 2.167s; they
have no established connection or server response and cannot be labelled backend
failures. Entries 16–18 are serial reads ending at 20.003/20.001/20.003s, matching
the client's existing 20s read deadline. Follow-up gaps are approximately
250/500/1000ms, matching bounded refresh retry, not simultaneous request flooding.
Entry 19 then succeeds in 3.919s (including 1.045s blocked); entry 21 is the explicit
after-approval refresh, 2.560s. Entries 23 and 25 are subsequent component/live
refreshes, 2.372s/2.859s. A concurrent app GET lasts 67.034s through the same
protocol transition. These establish a transport stall affecting multiple reads,
not 20s SQL execution per aborted request.

The HAR websocket receives the original committed change at 13:58:33.817 MYT,
with app/zoom scopes and the exact mutation ID, approximately 738ms after the
handler's commit-publication timestamp. The pending client suppresses its own
notification and explicitly refreshes on the eventual response. This explains
why successful server mutation and visible refresh can be separated by the
transport stall. Existing coalescing/version/abort tests remain applicable.

Approval's post-PATCH GET and durable verification succeeded in the recorded
runtime. HAR entry 20 also verifies the saved parent meeting/link as AVAILABLE at
13:59:35.672 MYT, but that route checks parent identity/host, not every occurrence.
The screenshots at 14:27 show the October 30 08:30–12:30 desktop entry and no
October 26 morning entry, while BrightPath shows the Replacement and mapping
ending 9782. Desktop cards expose no meeting/occurrence IDs. Current Zoom provider
state and the desktop entry's exact account/meeting/occurrence have **not** been
directly read; titles alone cannot settle whether it is the same live resource. An authorized read-only Zoom GET and screenshot/HAR
identity comparison remain required. No live provider writes were made.

## Complete workflow and protected consumers

1. Class Detail's Add Replacement carries exact Regular ID, Class, Weekly Slot,
   original account and meeting ID into Zoom Schedule. Source selection and
   submission validate the exact active source and persist its source audit.
2. Teacher submission reserves a PENDING request; it makes no provider mutation.
   Approval is server-restricted to Main Admin, verifies selected team Teacher,
   Calendar capabilities, occupancy and source identity.
3. Same-account approval uses the durable V3 receipt even with rollout flag off:
   resolve exact owned resource, freeze source frames, lock account/parent, claim
   mutation with CAS, PATCH only occurrence start/duration, GET to confirm target,
   original absence after ID rotation, unchanged parent/link and siblings.
4. Cross-account approval retains the existing independent creation/verification,
   exact original recurring occurrence or restored one-off cleanup, and receipt
   recovery rules. A PENDING request never removes its original.
5. Only verified results atomically mark Regular REPLACED, create its linked
   Replacement and publish BOOKED. Failed/uncertain results retain PENDING and
   durable intent; retry reconciles without duplicate PATCH/meeting creation.
6. Database commit notifications publish app/zoom scopes to the saved Class team;
   Class Detail/Timetable reload authoritative data and Zoom Schedule explicitly
   reloads after approval. Existing read-version guards reject obsolete reads.
   The focused component/publication regressions exercise this without page reload.
7. Calendar sync remains deferred through the existing responsible-Teacher path.
   Attendance sessions, records, notes, Extra lessons, stable slot/series mappings,
   historical types/source links and server permissions are unchanged.

QA impact: LES-02/06/07, ZM-01/04/05/06/08, RF-01/04, CAL-05, TIM-01, HIS-03.
New regressions cover both accounts, created direct and imported shared-series
mappings, multiple slots, exact original absence, unchanged siblings/link/mappings,
PENDING/no provider writes, verified account publication, duplicate approval,
uncertain GET failure and same-operation recovery. Existing tests protect
cross-account cleanup/recovery, Attendance, Extra, Calendar and refresh behavior.
No migration or schema change.

## Validation

- Pre-repair reproduction: four account-identity assertions fail on main; the
  uncertain-PATCH safety control already passes.
- Focused replacement/provider/recovery/refresh tests: 132/132 PASS, no skips.
- Separate production build: PASS.
- Lint: zero errors; two existing unused-variable warnings in app/page.tsx and
  components/zoom-import.tsx.
- Full `npm test -- --test-concurrency=4 --test-timeout=180000`: 2148/2148 PASS,
  no failures/skips, including its production build.
- Final whitespace/conflict-marker checks: PASS.

All test provider traffic is fake and databases are isolated. Real staging,
provider verification and deployed latency: NOT RUN. No merge, deployment,
migration or live Zoom/Google writes performed.

## Next gate

Review Draft PR and CI. After separate deployment/QA authorization, ChatGPT Work
should record deployed SHA, role, Malaysia timestamp and provider evidence for
Teacher Pending -> Main Admin Approve on each account, including approval account
changes, created/imported multi-slot Classes, original absence and unchanged
siblings/parent/link. Capture Server-Timing and lifecycle/Zoom HTTP timings for at
least three comparable approvals; distinguish SQL execution/connection overhead,
provider latency and refresh latency. Inject uncertain/lost responses only in an
approved test environment and verify retry does not duplicate resources. Verify
Class Detail/Zoom Schedule/Timetable refresh in both users' open views, Calendar
ON/OFF/ownership and preserved Attendance/Extra/history. Never infer staging PASS
from local tests or a Synced label. Existing corrupted bookings are outside this
source-only repair and must not be rewritten automatically.
