# PR #176 continuation coverage

Reviewed against origin/main `6257cd18309a459433298fea76b760e627548f62`, including merged replacement PR #177 (`b099f6dc1c1a1dfe7d477d49ffa3b38c558b13c0`). Original #176 head: `7b269a4b3fc9b2b1a6b9b93782d6b480da6831c2`. Its full 74-file diff uses merge base `d3e50ac19bf8270952c3b947214976c32881e65b`; comparing only the head trees would incorrectly treat subsequent main improvements as PR goals.

| Original goal | Before continuation | Continuation result / implementation evidence |
| --- | --- | --- |
| Teacher Zoom Import, organization accounts, scoped Class identity | Present in #177 | Keep `app/api/zoom-import/route.ts` permission and redaction tests |
| Global Ignore restricted to Main Admin | Present in main/#177 | Keep actor-role check; do not widen permissions |
| Import multiple meetings without duplicate provider setup | Present in main's reviewed queue | Keep `forwardZoomImportReview`, `importClassQueue`, normal Create Class review and atomic import mapping write |
| Explicit FIXED / TEAM Weekly Schedules; legacy compatibility | Present in #177 | Keep `weeklySlotInputs`, editor and LEGACY migration default |
| Exact, atomic Teaching Team occurrence claims | Present in #177 | Reuse `claim_shared_occurrence`; preserve claim retry and CAS guards |
| Class Detail Take Lesson entry point | Missing | Add active-member/exact-slot claim button for upcoming or currently available unclaimed Regular lessons |
| Class Detail Teacher My Lessons / All Lessons | Missing | Add presentation filter/toggle within existing server-authorized Class data; Admin keeps all lessons |
| Occurrence-specific operational controls | Server present; Class Detail UI incomplete | UI matches existing responsible Teacher OR Substitute permission; class/team membership alone does not enable Attendance |
| Teacher dashboard lesson scope | Incomplete: showed other fixed teachers' lessons and counted them | Use same policy for My Lessons, weekly count and claim/operation controls; include substitutes and claimable shared lessons |
| Shared lesson must be claimed before substitution | Server present in #177 | Hide premature substitute action in Class Detail; retain server guard |
| Per-slot Zoom ownership; partial unique indexes | Present in main | Preserve exact slot/provider identity and existing SQLite/PostgreSQL migrations |
| Per-slot reconciliation, account changes, retry, per-account cleanup errors | Present in main | Preserve `reconcileZoomClassSlots`, disabled projection/retry and owned-mapping cleanup |
| Exact occurrence Zoom cancellation/restore; provider-first ordering | Present in main | Preserve exact mapping selection and confirmed cleanup before lifecycle write |
| Deterministic/idempotent rolling materialization, finalized exclusions, batches | Present in main | Preserve deterministic IDs, occurrence-limited replenishment and claimed Teacher retention |
| Attendance associated by durable occurrence ID | Present in main | Preserve `attendanceSessionForOccurrence` and historical attendance |
| V2 recovery graph, disabled provider projections after restore | Present in main/#177 | Preserve snapshot v2 relationships, claim identity and provider follow-up |
| Substitute team eligibility, interval conflicts, attendance locks, roster PDF | Present in main | Preserve exact-occurrence workflow and current/finalized roster selection |
| Cancel/reschedule recovery draft | Present in main, hardened after #176 | Preserve user-scoped draft-before-cancel, source verification, retry identity and Continue flow |
| Cross-tab mutation refresh, Server-Timing, deferred Calendar sync | Present in main | Reuse authoritative `post` refresh; retain race guards and timing instrumentation |
| Zoom Schedule timeout/polling, role permissions, lesson details/actions | Present in main, hardened after #176 | Preserve current bootstrap/polling and provider/attendance projection |
| Class Student List month filtering, title/filename, shared schedule display | Present in main/#177 | Preserve `reportMonthWindow`, schedule applicability and current-roster semantics |
| Report CJK renderer and current UX | Main has later implementation | Keep reusable renderer and selected-month UI; do not restore old inline renderer |
| Migration history/schema diagnostic and runner checks | Present in main | Retain hash-based PostgreSQL plan and existing journal/history behavior; no schema changes needed for this continuation |

## Deliberately retained later main behavior

The #176 head still contains the older direct bulk-save/Link existing Class import interface and weaker provider mapping fallbacks. The baseline already had that interface; #176 added Teacher access around it. Main subsequently replaced it with reviewed Create Class and atomic identity persistence. The Teacher Import goal is already delivered in #177 through that current workflow. This continuation does not restore those older flows, loosen authorization, remove main's provider diagnostics or replace main's CJK renderer.

All Lessons is a presentation toggle over the Class data already authorized by GET /api/app; it never fetches other Classes or grants mutation permissions. Original Teacher and assigned Substitute both retain the operational access already provided by #177. Cancellation/restore and Teaching Team administration retain existing server rules.

## Migration and live-environment boundary

This continuation changes only presentation and regression coverage. It adds no migration, edits no journal timestamp/hash, and executes no staging migration. Prior read-only staging diagnosis found migration 0018 missing at that time; successful local verification does not establish that staging has since applied it. Use the existing main-only Migrate staging database workflow for authorized staging migration work.

## Validation

- Related Class Detail/claim/dashboard/mutation tests: 30/30 passed.
- Complete `npm test`, including production build: 714/714 passed, zero skipped.
- `npm run lint`: passed, zero errors; six existing warnings in unchanged declarations.
- Migration/assignment tests: 15/15 passed; all 15 SQLite SQL files replayed, additive LEGACY upgrade and assignment constraints checked.
- All 19 PostgreSQL SQL files replayed in disposable PostgreSQL 16 with networking disabled; translated exact claim SQL, repeat requests, competing claims, preserved upgrade rows and assignment CHECK constraint verified.
- `git diff --check`: passed; repository-wide conflict-marker scan: none.
- Initial complete run found a missing sqlite3 CLI. A real Debian sqlite3 binary and matching library were extracted into workspace, and the complete suite was rerun successfully. No tests were skipped or weakened for that environment issue.
