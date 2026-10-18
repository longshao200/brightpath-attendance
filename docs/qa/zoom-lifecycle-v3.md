# Zoom Lifecycle V3 — occurrence preservation

Approved redesign supplied by the owner on 18 October 2026. Baseline: fetched
`origin/main` at `ca2cf01caed83499265e81b9b1906f86d3838edc` (PR #239).
Branch: `feature/zoom-lifecycle-v3`. Delivery is a Draft PR, with no merge,
deployment, schema migration or live Zoom mutation authorized in this task.

## Release gate and provider assumptions

`ZOOM_LIFECYCLE_V3` is a server environment variable. Only the exact string
`true` enables V3. Missing, false and other values retain the existing paths.
No checked-in environment enables it. The authenticated Zoom Schedule response
exposes `zoomLifecycleV3: true` only when enabled; this gates Edit lesson time.

**Real Zoom feasibility is NOT VERIFIED.** Tests exercise actual wrappers, route
SQL and services against isolated databases and mocked Zoom responses. They
cannot establish that Zoom honors occurrence-only PATCH, preserves the parent
join URL, returns a complete occurrence collection, or leaves siblings unchanged.
The release gate remains closed pending separately authorized staging/provider QA.

The PATCH wrapper sends only `start_time` (explicit +08:00 offset) and `duration`
to `/meetings/{id}?occurrence_id={precise-id}`. It cannot accept series recurrence
fields. GET reads are uncached and account-qualified. Before and after mutation,
verification requires the original meeting ID, host, exact valid HTTPS Zoom join
URL, type 8, complete unique occurrence IDs and schedules, unchanged recurrence,
topic/timezone and every sibling's ID, instant, duration and status. A unique
new occurrence ID is accepted only if the old ID disappears, the target schedule
matches, and all siblings remain identical. The new ID is saved for later actions.

GET response completeness and strict duration/status evidence are assumptions to
validate with Zoom. Incomplete evidence blocks publication. Parent start-time
metadata is not used as occurrence evidence. URL comparison preserves the entire
URL, including its password query; never put full URLs or tokens into public QA logs.

## Implemented behavior and persistence

- Regular Edit changes only its exact occurrence and saved lesson schedule. It
  retains REGULAR, lesson ID, teacher/slot, Attendance and Notes. The original
  rule date is reserved so rolling generation and UI projections cannot recreate
  the old Regular or overwrite the occurrence override.
- Same-account Replacement uses the existing exact Regular source selector and
  approval flow. PENDING performs no mutation. Booking moves the occurrence,
  verifies it, then atomically publishes Regular REPLACED, a distinct linked
  REPLACEMENT and the booking's shared provider meeting identity.
- Replacement Edit preserves its type/source. Cancellation moves the verified
  occurrence back to the frozen Regular schedule and verifies identity, duration
  and link before atomically cancelling Replacement and reactivating Regular.
- Regular Cancel captures exact identity and deletes only that occurrence. A
  retry verifies its durable receipt; it never deletes the parent meeting.
- Regular Restore verifies an externally recovered original occurrence. There is
  no verified occurrence-only Recover API. An absent/deleted occurrence remains
  BLOCKED; meeting-level Recover, series PATCH and fresh-meeting fallback are not
  attempted by this path.
- Cross-account booking reuses the established durable creation/cleanup service
  under the selected target credentials. A shared source-series lock prevents it
  racing a same-account move. Existing creation/cleanup markers preserve retry
  behavior and account-qualified identities.
- Imported shared-series members use their explicit account/series/slot mapping.
  No import-origin exception can create a same-account meeting.
- Extra and non-Zoom behavior remain on their existing paths. Class Archive and
  Restore services are unchanged. A changed Class mapping blocks use of obsolete
  V3 resources. Google Calendar retains its existing ownership/sync services.

No new table or migration: `audit_logs` stores V3 operation receipts, current
lesson provider pointers and account-qualified parent-series locks. Receipts
freeze the request, source lesson(s), safe actor fields, team, Class, Weekly Slot,
provider mappings and booking/source evidence before mutation. They never copy
account passwords or tokens. CAS claims the provider mutation once. An atomic
batch locks and revalidates frozen rows, protects Attendance, publishes lesson/
booking/provider-pointer changes and the PUBLISHED receipt, and releases the lock.

After a lost provider response, MUTATING receipts perform GET verification rather
than another mutation. Provider success followed by DB failure resumes publication;
a lost commit response returns the published receipt. A reloaded client may resume
only an identical pending intent that owns the series lock. Changed payloads,
permissions, linkage or Attendance block publication. There is no timed lock steal.
A PREPARED read/guard failure can release a provably unmutated lock; uncertain
provider outcomes retain ownership until reconciled.

Committed edits publish the existing app/attendance/zoom refresh scopes to the
saved Class team. The originating drawer refreshes without a page reload and
still refreshes if browser storage is unavailable. Stale edit snapshots are rejected.

## Remaining BLOCKED cases

1. Deleted Regular occurrence absent from authoritative GET: exact recovery has
   no verified supported API. External recovery followed by exact GET verification
   is supported, but is not claimed proven against real Zoom.
2. Legacy cancellation without a V3 original link/host receipt; legacy restored
   one-off sources; legacy/in-flight same-account replacements; or missing,
   ambiguous, changed or inaccessible account/host/series/slot identities.
3. Cancellation/Edit of a Replacement without a V3 occurrence pointer (including
   existing cross-account one-offs): V3 refuses to invent a recurring source. No
   false Regular activation or silent fresh-meeting fallback occurs.
4. Unknown PATCH/DELETE outcome with no verified intended result, inconsistent
   siblings/link/recurrence, ambiguous occurrence ID rotation, changed local state
   or protected Attendance. A definitive provider failure does not authorize a
   blind repeated mutation. Retain receipts and reconcile the exact operation;
   do not clear the lock or book another meeting to hide the failure.
5. Started/past lessons, equal start/end times, and unsupported/incomplete provider
   recurrence evidence. Overnight durations below 24 hours are supported.

## Historical review and impact

Reviewed PRs #182, #187, #202, #209, #220, #224, #229 and #230. The array-versus-
meeting error, series-PATCH false recovery, missing-occurrence limitation, deliberate
fresh-meeting policy, native date/time guards and PostgreSQL text/time comparison
repair are separate historical findings. None proves real occurrence PATCH/link
preservation. V3 supersedes lesson-level fresh-meeting policy only behind its flag;
Class-level fresh Restore remains the approved existing design.

Also inspected current #236/#237 imported-series ownership and Replacement cleanup
code. Current Notion Requirements, Decision Log, QA Evidence and Coverage Map were
read; the supplied approval supersedes their older investigation-only boundary.
Source/local tests, CI, staging deployment and real provider evidence remain separate.

Direct consumers: Zoom booking/approval, lesson cancel/restore/edit, Class Detail,
Dashboard, Timetable, Attendance/History, Zoom Schedule and team refresh channels.
Protected invariants: stable Weekly Slots, exact teacher/Class authorization,
Attendance/Notes, source linkage, sibling occurrence identity, account isolation.
Conditional integrations: Zoom and existing Calendar hooks. No Calendar ownership,
OAuth, Class Archive/Restore, Extra, enrolment or Reports redesign.
QA families LES/ZM/CLS; selected downstream cases `HIS-03`, `QR-01`, `TIM-01`,
`RF-01`, `RF-04`, `CAL-03`. These are acceptance identifiers, not staging PASS claims.

## Exact staging QA handoff — NOT RUN

Owner: separately authorized ChatGPT Work/operator. Before any mutation, obtain
explicit QA authorization naming the staging environment, deployed SHA, disposable
Zoom Account 1/2 identities, host(s), Classes/slots, recurring parent IDs, exact
occurrence IDs, permitted DELETE/PATCH/CREATE operations and cleanup scope.
Do not run live operations from this implementation task. Do not enable production.

1. Review the Draft diff and CI. Deploy only through a separately approved staging
   action; record actual deployed SHA. With V3 absent/false, compare Teacher and
   Main Admin flows to the baseline, including Extra and the existing Class
   Archive/Restore contract. Confirm Edit lesson time is hidden. Check an unrelated
   non-Zoom lesson and Calendar setting retain their behavior.
2. With QA approval, enable V3 in staging only. Create/identify disposable recurring
   fixtures for each account: BrightPath-created, imported single-slot and imported
   shared multi-slot. Use future dates, with at least two siblings. Record the full
   authoritative GET privately: account/host/parent/occurrence IDs, original and
   target Malaysia instants/durations, recurrence and join URL fingerprint. Confirm
   the saved mapping and source lesson IDs match before touching Zoom.
3. Teacher + Main Admin Regular Edit: change date across a weekday/week boundary
   and change time/duration; verify one occurrence-specific PATCH between provider
   GETs, exact parent/link/host retention, identical siblings, REGULAR and lesson ID
   retention, old-date suppression, and rolling materialization retaining the edit.
   Check Class Detail, Dashboard, Timetable and Zoom Schedule plus a second saved
   team member's open browser without reloading. Confirm no outsider notification.
4. Teacher Add Replacement: submit and verify no Zoom write while PENDING. Approve
   as Main Admin. Also test direct Admin booking. Require one precise PATCH,
   no POST/DELETE, the same parent/link/host, original REPLACED and one linked ACTIVE
   Replacement. Edit it and confirm type/source do not change. Repeat on both
   accounts and imported shared siblings. Never accept two ACTIVE local lessons.
5. Cancel that Replacement: require one precise PATCH back, original schedule and
   duration/link/identity verification, Replacement CANCELLED with history retained,
   and only then Regular ACTIVE. Repeat cancel, double-click and retry from a second
   browser; require no duplicate provider mutation or local lesson.
6. On a separate disposable occurrence, Regular Cancel: require exact DELETE only,
   parent/link/host receipt retained and siblings unchanged. Restore while absent
   must return `ZOOM_V3_BLOCKED`, leave it CANCELLED, and issue no POST, Recover or
   series PATCH. Only if independently authorized external recovery is available,
   recover outside BrightPath and verify that the exact original ID/schedule/link
   can pass GET-based Restore. Changed IDs/links must remain BLOCKED.
7. Cross-account Replacement: source Account 1, target Account 2, then reverse on
   a separate fixture. Require selected-target-only creation, exact source-only
   cleanup, durable source/target receipts and no target sibling reuse even when
   numeric IDs coincide. Retry the same booking after simulated response loss;
   verify one target meeting. V3 cancellation of legacy/cross-account one-offs
   without a V3 pointer must BLOCK rather than guess source recovery.
8. Use controlled staging fault injection: lost PATCH response, failed post-GET,
   provider success + DB publication failure, lost DB commit response, permission/
   source/mapping change before commit, and concurrent same-/cross-account bookings.
   Retry identical intent after reload. Inspect receipt phase and series owner;
   require no additional provider mutation while outcome is unknown. Failed PATCH-
   back must leave the original REPLACED. If a provider operation changes occurrence
   ID, verify unique safe reconciliation and the subsequent PATCH/DELETE's exact ID.
9. Protect an occurrence with OPEN and CLOSED Attendance and a saved Lesson Note.
   Attempt Edit/Replacement/Cancel/Restore as authorized and unauthorized Teachers.
   Require rejection, no provider mutation, unchanged sessions/records/notes and
   stable IDs. Test stale edit snapshots, missing source links and account switches.
10. For every case record environment, deployed SHA, role, Asia/Kuala_Lumpur time,
    exact steps, redacted request method/path/account and HTTP/Zoom codes, receipt
    phase, DB IDs/state, provider before/after fingerprints, sibling diff, and
    expected versus observed PASS/FAIL/BLOCKED. Fail the release gate on any identity,
    link, sibling or publication discrepancy. Separate local/CI results from this
    evidence. Retain uncertain-operation receipts; reconcile before any flag rollback
    or cleanup. No automatic merge, production deployment or broad lock deletion.

## Local verification

Final command results and Draft PR identity are recorded in the PR description.
The V3 suite covers both databases for Regular Edit, both accounts, imported shared
sources, Teacher PENDING/approval, exact cancellation/Restore, ID rotation, stale
clients, concurrency, failure recovery, protected Attendance/Notes, materialization,
permission boundaries and committed UI refresh. Legacy regression fixtures freeze
12 October 2026 because their hard-coded 18/19 October lessons otherwise expire;
this changes test clocks only and leaves production guards intact.

Final local results: V3 focused **24/24 PASS**; full `npm test` **1,836/1,836
PASS**, zero failures/skips; independent `npm run build` PASS; full/relevant lint
PASS (zero errors, two inherited full-repository warnings); staged/working diff
whitespace and tracked conflict-marker scans PASS. Standalone TypeScript is not
clean: **39 inherited diagnostics on both base and feature**, with no new
categories/counts or diagnostics in the new V3 modules. Native SQLite CLI and local
Worker test networking were supplied only to the execution environment. Provider,
staging/browser QA and release remain **NOT RUN / BLOCKED**, not inferred from tests.
