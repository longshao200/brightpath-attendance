# Student bulk permanent removal repair

Base: freshly fetched origin/main `55bfe774d338069bb25f948c0b408e25677dc5be` (merged #206). Independent branch: `repair/student-bulk-permanent-removal`.

## Evidence and confirmed defects

Read all text and ten screenshots in `system bug (4).docx`. Screenshot 5 shows 62 selected Students, the permanent confirmation busy, disabled controls and the toolbar displaying “Archiving…” during permanent removal. Its text reports no visible result after refresh. This demonstrates the observed UI state, not a failed/partial/successful database request. Other attachment requests and suggestions are not instructions for this repair.

Read the latest Notion Current Requirements, edited 2026-10-09, https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8. Students remain shared centre-wide records; Main Admin and Teacher retain role-based permissions. Enrolment controls Class membership. Retain Student recovery for 90 days. Checked merged #194/#196 membership/freshness repairs and #181 recovery boundaries, plus current main's #206. No Teacher deletion rules are applied.

Confirmed on the base source with isolated SQLite and the actual bulk handler:
- 62 Students produced 253 independent DB executions plus one deletion batch. Each Student's recovery helper read the profile, read enrolments/Attendance references, and wrote its snapshot outside the deletion transaction. PostgreSQL opens a connection/transaction per independent execution. A partial snapshot failure could leave AVAILABLE snapshots for live Students; successful concurrent requests could duplicate snapshots. This architecture amplifies round-trip latency, without establishing actual staging latency.
- The client awaited an unbounded fetch. Its targeted success patch removed Student/roster/history rows but left Class counts, session aggregates and the summary inconsistent, and the action was excluded from authoritative refresh.
- React busy state alone allowed a second click before render. The bulk Enrol/Remove dialogs had the same premature-close window. Archive omitted immediate roster/count updates. All three related modes bound up to 200 IDs per statement, exceeding D1's 100-binding limit.

The reported real 62-Student request's outcome and exact staging cause remain **BLOCKED**: no request/Worker/DB trace, deployed SHA, authenticated read-only QA context or operation identifiers were provided. It was not retried and no real Student was deleted.

## Final flow and safety

The bulk UI persists a UUID operation and frozen selection in sessionStorage before dispatch. Synchronous locks protect both dialog and Home handler; selections/other bulk actions are disabled during execution or an unresolved permanent operation. HTTP POST is bounded to 30 seconds, followed by a read-only result check bounded to 10 seconds. Abort does not claim to undo the server transaction. Network/timeout/uncertain errors never automatically send another deletion. Busy ends; unresolved results show a Check result action and the observed remaining count. Reload reopens result checking for the same signed-in account, without a destructive request. Definitive validation/rollback errors clearly state no Students were removed by that operation.

The server revalidates role, active account and exact normalized string IDs (1–200). JSON selection uses one binding, avoiding D1's binding limit. One atomic batch inserts/locks the operation receipt, locks the active account and selected Student FK parents/dependencies, rechecks the full selection, writes all snapshots with INSERT SELECT, checks snapshot completeness, deletes the original three dependency sets and records completion. PostgreSQL uses the existing single-connection transactional batch; D1 uses its atomic batch. Constraint, ignored-snapshot or late dependency failures roll back the snapshots, receipt and deletion. Same-operation retries converge on the receipt; overlapping operations cannot delete half their selection or create duplicate snapshots. Different selection/account reuse is rejected. Existing recovered identities are preserved when an old completed operation is checked/replayed.

The response supplies current active rosters with enrolment/Student status, affected Class IDs, session counts and authoritative Student/Attendance summary. Home immediately patches Students, selection, selected Student/drawer, Class roster/count, open/closed session aggregates and associated History/Reports inputs, then starts one version-fenced background refresh. Reads started before or during the write cannot overwrite confirmed results. Failed refresh retains confirmed deletion and asks for Refresh, not another deletion. Cross-tab mutation signaling is best effort and cannot turn a committed deletion into a displayed failure.

Enrol/Remove/Archive retain their existing scopes and contract. Only reproduced shared problems were fixed: synchronous dialog/toolbar guards, D1-safe bulk ID binding, Archive's roster/count patch, background authoritative refresh and truthful shared busy text. No provider or schedule behavior is changed.

## Scope and prepared schema

Student deletion still removes only selected `attendance_records`, `enrolments` and `students`. Shared Class, lessons, Attendance sessions/Lesson Notes, Teacher, other Students and their history remain. Student snapshots remain V1: original profile, enrolments and the existing historical Attendance reference fields. This does not add full erased-Attendance recovery or apply irreversible Teacher removal semantics. Existing restore behavior and 90-day expiry are unchanged.

Prepared, not applied externally: SQLite `0018_student_removal_operations.sql` and PostgreSQL `0022_student_removal_operations.sql`, both schemas/journals updated. The receipt contains operation/account/Student IDs, completeness guard, affected Class IDs, timings and expiry, not a second profile/history copy. Its opaque original actor ID is intentionally not an account FK so receipts do not change Teacher deletion dependencies. Only the existing recovery snapshot permits restore; a receipt never extends the 90-day recovery window. Missing receipt schema fails before deletion with an explicit readiness error. Deployment and schema review/application are separate operator work.

## Verification and local performance

Actual API handlers, real relational constraints, atomic test transactions on SQLite and embedded PostgreSQL (PGlite); actual React confirmation/Home/load functions and controlled responses. Cover 1/62/200 Students with enrolments/closed history; snapshot and late DB failure; ignored snapshot; foreign-key dependency; invalid/missing IDs and write-time account revocation; retained Teacher permission; duplicate/same-operation/different-selection/overlapping calls; lost response/status check; immediate UI state; stale GET/late POST; persisted reload check; recovered identity replay; 200-Student Enrol/Remove/Archive preserving completed history.

One focused run, milliseconds:

| Local engine | Students | Snapshot DB stage | Deletion DB stage | API request | Authoritative GET refresh |
| --- | ---: | ---: | ---: | ---: | ---: |
| SQLite | 1 | 0 | 0 | 24 | 17 |
| SQLite | 62 | 0 | 0 | 8 | 4 |
| SQLite | 200 | 1 | 2 | 6 | 3 |
| Embedded PostgreSQL | 1 | 5 | 4 | 45 | 40 |
| Embedded PostgreSQL | 62 | 8 | 7 | 36 | 32 |
| Embedded PostgreSQL | 200 | 18 | 12 | 69 | 31 |

Snapshot/deletion stages are DB wall-clock intervals recorded inside the receipt. API timing includes local handler/response parsing; refresh is the actual local GET projection. Setup/compilation and assertion queries are excluded. Clock rounding can yield zero. Fixed transaction/projection query count replaces per-Student network calls. These are isolated local samples, not staging measurements or proof of a production speedup. The base reproduction with synthetic 5 ms query latency took 1,007 ms for 62, with 253 independent executions; it is a structural comparison, not a like-for-like production benchmark. Component tests separately capture request/refresh timing with controlled deferred responses.

PostgreSQL concurrency tests use the fixture's serialized transaction queue; they prove operation/rollback contracts, not real multi-connection lock latency or absence of production deadlocks. Real PostgreSQL/Hyperdrive and browser/staging latency require QA evidence.

Final verification: all 1,092 tests pass, no skips; lint has zero errors and six inherited warnings; the final full suite includes the production build, and a standalone build also passed. Diff check and tracked-source conflict-marker scan pass. 33 new API/component regressions replace four obsolete implementation-shape assertions. No live deletion, migration, provider I/O, merge or deployment was performed.

## Staging follow-up

1. Read-only investigation of the original 62: identify deployed SHA and request timestamps/status/body, compare Student/enrolment/Attendance state and existing recovery snapshots. Report completed, failed or partial only from evidence. Do not resubmit the original selection.
2. Review the appropriate additive receipt migration and runtime DB identity before separately authorized release; do not run it as part of this repair.
3. After authorized release, use newly created approved QA-only sets of 1, 62 and 200, including enrolments/history. Capture auth, snapshot, DB, full HTTP request and browser refresh timings, request limits and provider-free behavior. Verify all visible counts/History/Reports and error/result-check/reload paths.
4. Test real PostgreSQL concurrent connections, overlapping selections, account revocation and interrupted COMMIT responses. Verify complete rollback/idempotency and existing 90-day Student recovery. Local tests are not staging PASS evidence.
