# Zoom performance and account labels — 20 October 2026

Source baseline: `2f8243aad0fe1c7dc22773918ccab24279105405` (fetched GitHub main).
Branch: `repair/zoom-performance-account-labels`. No migration, merge, deployment,
or live Zoom/Google/DB write was performed. Local evidence is not staging PASS.

## HAR findings

Both supplied HARs were parsed locally; raw files, cookies, student/teacher data,
meeting IDs/links, request bodies and response bodies are **not** committed.
[Sanitized summary and source-file hashes](har-summary.json).
Times below are Malaysia time on 20 October 2026.

| Action | Start | Browser duration | Server evidence |
| --- | --- | ---: | --- |
| Cross-account Replacement Approve | 13:23:31 | 25.438s | auth .155s, occupancy .408s, preflight .676s, booking 23.728s, total 24.967s |
| Same-account V3 Replacement Approve | 13:31:26 | 4.182s | booking 3.727s, total 3.983s; response providerStatus VERIFIED |
| Cross-account Replacement Approve | 13:39:15 | 72.021s | auth .433s, occupancy 1.357s, preflight 2.376s, booking 66.241s, total 70.407s |
| Teacher Cancel that last Replacement | 13:41:13 | 30.545s | HTTP 200, cancellation CANCELLED, originalRestoreStatus RESTORED; no stage Server-Timing |

Four Extra approvals took 3.614/2.201/2.177/2.458s. Their provider_flow stages
were 1.439/1.713/1.733/1.743s respectively. Browser blocked/send/receive times
were negligible on the slow mutations. Teacher cancellation's occurrence ID
matches the last slow approval's lesson ID (compared privately, IDs omitted).
The HARs do not establish the deployed SHA or feature-flag state; source-path
classification uses response shapes and current code, not a verified deployment.
WebSocket HTTP 101 lifetimes and the malformed 1969/status-0 entry are excluded.

DB-only reads were also slower in the same period: Main Admin Zoom Schedule
server total .100s at 13:33:39 versus 2.552s at 13:39:10; Teacher schedule total
.192s at 13:36:42 versus 2.555s at 13:41:38. These endpoints do not call Zoom.
This independently shows a DB/request latency component.
It does not locate the database region, connection queue or slow SQL operation.

## End-to-end trace and repair

Client entry: Zoom Schedule's `review` in `components/zoom-schedule.tsx` prevents
repeat submissions while busy, POSTs approval, signals the mutation, closes the
drawer and reloads the targeted schedule after success. Class Detail's existing
Cancel confirmation calls `post` in `app/page.tsx`; `api` attaches a stable
operation ID for lifecycle reconciliation. Confirmed cancellation applies the
returned exact-occurrence delta before a background full projection refresh.
Refresh failure is reported separately from committed cancellation. These client
paths and notification/refresh semantics are unchanged. HAR request durations
exclude the later refresh/DOM paint; no live click-to-visible after time is claimed.

- **Replacement approval:** authenticated Main Admin → saved Teacher authorization,
  Calendar schema capability, account occupancy/source eligibility →
  `finishReplacementBooking` → `bookZoomReplacement`. Same-account V3 uses exact
  occurrence GET/PATCH/GET and durable publication. Cross-account uses the existing
  source lock when V3 is enabled, fresh target meeting receipt/host/POST/verification, repeated fresh
  source guards, exact original cleanup/absence verification, then guarded
  publication of BOOKED + REPLACED + exact Replacement. Calendar sync stays in
  `waitUntil` after publication and is not awaited on approval's response path.
- **Extra approval:** claim pending booking → selected account token/host/POST/GET
  verification (or verify persisted meeting) → authorized local publication →
  deferred Calendar sync. This path is unchanged.
- **Replacement cancellation:** exact Class/team/occurrence/Attendance checks →
  durable exact Replacement provider cancellation → synchronous owned Calendar
  cleanup → local cancellation receipt → exact source recovery, including fresh
  saved-host meeting creation/verification on the cross-account path → guarded
  Regular activation → deferred source Calendar sync. Same-account V3 retains
  PATCH-back with exact identity/sibling verification.
- **Confirmed avoidable cost:** each cross-account source snapshot opened seven
  independent DB transactions, repeated nine times in the measured approval.
  PostgreSQL's adapter connects, initializes transaction-local schema/timezone,
  runs SQL, commits and closes for each scope. Batch those seven independent reads
  into one transaction at **every existing guard boundary**. No guard is cached or
  removed. Cancellation's repeated target/eligibility/schedule reads also share
  a transaction; mapping revalidation remains afterward.
- No successful-path sleep/backoff loop was found. CAS/series ownership conflicts
  fail closed; no lock expiry, broad unlock or provider call inside a DB batch was
  added. Actual deployed PostgreSQL lock waits cannot be determined from HARs.
- Safe Zoom HTTP timing logs now record account, method, resource category,
  occurrence-selector boolean, status and duration, including response parsing.
  They exclude paths/IDs/links/headers/tokens/bodies. Existing 8s provider and DB
  deadlines are unchanged. Unknown provider outcomes still reconcile receipts.

The HARs prove that booking dominates slow approvals, but do not contain worker
subrequest traces, SQL timings, lock diagnostics, Zoom responses/retries or Google
cleanup timings. The repaired transaction amplification is confirmed in source
and isolated execution. Its exact contribution to 25.44/72.02/30.55s, provider
latency, and any infrastructure/locking cause remain unverified. No claim of a
measured live after-repair speedup is made.

## Local before/after measurement

Run `ZOOM_SCOPE_DELAY_MS=10 node scripts/measure-zoom-repair.mjs BASE_SHA`.
Real authenticated routes and SQLite SQL; isolated synthetic accounts and fake
Zoom HTTP; Calendar cleanup/sync are stubs. Provider call counts cover meeting/user
requests; fixture OAuth responses are not included in those counts. Each variant gets a fresh fixture.
Three samples per mode/variant; measured cancellation must restore its source.
Cross-account exercises the legacy flow with V3 off; same-account exercises V3
on. The HARs do not prove their deployed flag setting. V3 cross-account/legacy
cancellation guards are unchanged and require explicit deployed-flag QA.
Injected delay models connection/transaction-scope overhead, not live provider
latency or SQL execution time. Scripts compare baseline service source to repair.
[Raw measurements](local-measurements.json) include all provider call sequences.

| Mode / action | Before median (ms) | After median (ms) | DB scopes before → after | Zoom calls before → after |
| --- | ---: | ---: | --- | --- |
| cross-account / Replacement Approve | 1444 | 902 | 141 → 87 | 10 → 10 |
| cross-account / Teacher Replacement Cancel | 572 | 492 | 55 → 47 | 4 → 4 |
| cross-account / Extra Approve | 109 | 106 | 12 → 12 | 3 → 3 |
| same-account / Replacement Approve | 496 | 496 | 48 → 48 | 5 → 5 |
| same-account / Teacher Replacement Cancel | 544 | 534 | 50 → 50 | 3 → 3 |
| same-account / Extra Approve | 107 | 108 | 12 → 12 | 3 → 3 |

Cross-account approval retains 162 application queries and removes 54 connection/
transaction scopes; cancellation retains 57 queries and removes eight scopes.
The same-account and Extra controls retain their original scope/query/provider
counts; their small timing variation is not claimed as an improvement.
Only the two changed lifecycle services are swapped; route/SDK/logger code is
identical in both variants. These timings were collected without the full-test
load. They are synthetic local route measurements, not live after-repair timings.

## Labels, invariants and QA

Class Detail uses the actual booking/restore account for Extra/Replacement and
exact Weekly Slot mapping for Regular. My Classes uses linked slot accounts;
a Class using both displays `Zoom 1 / Zoom 2`. Only unambiguous legacy mappings
are used. Missing/invalid account evidence retains `Zoom`; other platforms retain
their existing labels. No meeting link, account assignment or provider identity
is modified by presentation.

Live Notion [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8),
[Decision Log](https://app.notion.com/p/3ea8e92e6ba781148dacd4bd238877ba),
[QA Evidence](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25) and
[QA Impact Map](https://app.notion.com/p/3fc8e92e6ba781779fe0e0235e19e00d)
were fetched. The latest decision withdrew the proposed cross-account standby
resource; current cleanup/fresh recovery remains intact. Regular Soft Cancel,
same-account V3, Class Restore, approvals, exact source linkage, Class V2,
Attendance/Notes/history, permissions and Calendar ownership are preserved.
QA IDs: LES-01/02/03/05/06/07, ZM-01/04/05/06/08, CAL-05, TIM-01, RF-01/04, HIS-03.

Local validation:

- Focused lifecycle regressions: 91/91 PASS; native restore matrix: 68/68 PASS.
- Card/Calendar/Replacement UI regressions: 16/16 PASS. Seven new label/snapshot/
  safe-timing cases are also included in the full run. Missing snapshot rows fail
  closed on SQLite/PostgreSQL; actual cards retain their existing actions.
- Final `npm test`: **2065/2065 PASS**, zero failures/skips (includes build).
- Final `npm run build`: PASS. Final lint: 0 errors / 2 existing warnings.
- Standalone `tsc --noEmit`: 36 errors on both exact baseline main and repair;
  diagnostic categories match after normalizing paths/lines. This is not a clean
  type-check PASS; existing diagnostics were left outside this repair.
- `git diff --check`, staged diff check and repository conflict-marker scan: PASS.
- Initial source-extraction UI fixtures needed the new label helper dependency.
  A completed intermediate full run passed 2061/2065; four native restore fault
  hooks still intercepted `.first()` and therefore did not fire for batched
  `.run()` reads. Hooks now mutate the actual saved slot at batch execution;
  all four still require blocked restore and safe retry. Final full PASS above
  supersedes that earlier result without weakening assertions.
- GitHub main was fetched/rechecked and remained at the baseline SHA. PR/CI are
  recorded in the handoff; no staging/provider QA or deployment is claimed.

Changed production files: `app/page.tsx`, `lib/zoom-platform-label.mjs`,
`lib/zoom-replacement-booking-lifecycle.ts`, `lib/zoom-class-sync.ts`,
`lib/zoom-api.ts`. Test changes: `tests/lesson-card-meta-runtime.test.mjs`,
`tests/replacement-display.test.mjs`, `tests/zoom-restore-native-time.test.mjs`,
`tests/support/zoom-repair-runtime.mjs`, `tests/zoom-platform-label.test.mjs`,
`tests/zoom-repair-performance.test.mjs`. Reproduction: `scripts/measure-zoom-repair.mjs`
and the three evidence files in this directory.

## Provider handoff — NOT RUN

After separately authorized staging deployment, ChatGPT Work QA must bind the
actual deployed SHA, role, Malaysia timestamp and approved disposable fixtures:

1. Both accounts/directions, created/imported/shared-slot Classes: Teacher submits
   Replacement PENDING (no provider mutation), Main Admin approves, then Teacher
   cancels. Confirm correct account/host/meeting/occurrence, exact source behavior,
   siblings, one effective lesson, history, and repeated/concurrent/lost-response
   reconciliation. Include same-account V3 and Regular Soft Cancel/Restore.
2. Extra approval/cancel and Calendar ON/OFF/disconnected/failure: preserve owned
   event deletion/creation, source event restoration, selected Teacher calendar,
   retry safety and user-visible partial success. Do not infer event deletion
   from a Synced badge or synthetic cleanup result.
3. Check Class Detail/My Classes labels against actual provider links on both
   accounts, multi-slot/mixed Classes, cross-account Replacement/Extra, fresh
   restored Regular and unknown/unlinked mappings. Verify refresh in Dashboard,
   Timetable and Zoom Schedule without reload.
4. Capture at least three before/after runs per action under comparable conditions.
   Correlate request IDs privately with Worker logs: approval phases, Zoom HTTP
   durations/statuses, DB connection/query/commit time and PostgreSQL lock waits,
   cancellation/Calendar cleanup and recovery. Investigate residual provider or
   infrastructure latency before claiming the original long-tail issue resolved.

Next gate: Draft review and CI, then separately approved staging/provider QA.
