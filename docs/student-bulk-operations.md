# Student multi-select and bulk workflows

Source baseline: freshly fetched `origin/main` **7b1bd48c4fc782026fd379f788064746599035f2**. Branch: `feature/student-bulk-operations`. PR #207 is already merged; its operation receipts, atomic recovery/deletion transaction and 90-day recovery remain the foundation.

Scope is Student bulk operations only. No Attendance report, PDF/XLSX, Zoom, Calendar, Class lifecycle or Teacher deletion product changes; no new dependency, application migration or binding. Single Student actions and their confirmations remain available.

## Cause and implementation

The base Enrol/Remove endpoint used one HTTP request but still issued one SQL write per Student: 63 Students meant 66 prepared/executed statements. Invalid/inactive Students could be omitted while Home announced the entire selection as successful. Permanent removal was already atomic after #207, but required manual result checking after uncertainty and reread large projections. Enrol candidate/current-roster, Class Students and Archive management did not share multi-select, scope resets or truthful item results.

- One reusable paginated list (25 rows/page) supports active Students, Enrol candidates, Enrol's Current Roster, Class Students and Archived Students. Selection spans only that filtered list; page selection does not overwrite other pages. Changing Class, filters, account or Teacher view clears the selection. The toolbar stays in document flow and wraps on mobile.
- Enrol/Remove use set-based SQL and batches of 32, with at most two client workers. PostgreSQL Archive uses one writable-CTE transaction, including the active actor lock, Student key locks, enrolment cleanup and unmarked OPEN-record cleanup; D1/SQLite retains an atomic statement batch. Archive/Permanent Remove keep a 63-item request atomic: progress is honestly 0/63 until commit, then it completes. Larger permanent selections use bounded 200-item transactions.
- Immediate busy state and completed/total counts prevent repeat submission. Frozen IDs, mode, target Class and UUID operations are saved before dispatch. All-success ends the operation, closes its confirmation and removes confirmed items from the current operation list; no result page, Check result button or previous-result banner.
- Item-level validation failures retain their reasons. Only definitive dependency/selection rollback permits recursive isolation; unknown commits and generic infrastructure failures are never split/reissued automatically. Retry excludes confirmed items. Unconfirmed items perform bounded status reads only; request abort never claims rollback. Pending state is separated by account and legacy #207 pending removals rehydrate through read-only verification.
- Both existing GET version fences and the new Student authority generation protect the list. A response overtaken by an authoritative Archive/Restore is checked again. Recovered or superseded identities are not patched, hidden or retried. Parent Enrol roster reads also have their existing version fence and one scoped reconciliation after a run.
- Confirmed responses immediately reconcile Student status/identity, Class rosters/counts, opened Student drawers and relevant session/history counters. One background app refresh reconciles remaining authoritative state rather than refreshing the entire app per batch.

## Permissions and business rules

[Current Notion requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8) define Student as a **centre-wide shared record**, not the creating Teacher's property. Main Admin and Teacher retain their existing Student-management rights. Class operations independently require an active authorized Class: legacy owner or saved Teaching Team for Teacher; Main Admin retains the existing management scope. Teacher View checks the real Main Admin account for actor/audit identity and the effective Teacher for Class access. Frontend role visibility is not the authorization boundary.

Every transactional write rechecks the active account, role/Teacher identity, selected Student state and applicable Class relationship. Direct full-result and compact removal APIs scope Teacher rosters, affected Classes and Attendance aggregates to their authorized Classes.

| Operation | Retained semantics |
| --- | --- |
| Enrol | Only active Students; unique Class/Student relationship, already-active enrolments unchanged, inactive enrolments reactivated without duplicating identity or history. |
| Remove from Class | End only active enrolment in the frozen target Class; retain Student identity, other Class enrolments and all Attendance history. Already-achieved state is idempotent. |
| Archive | Retain Student identity and historical/checked Attendance; end active enrolments and clear only unmarked PENDING rows in OPEN sessions. No permanent deletion or recovery snapshot. |
| Permanent Remove | Reuse #207 active-account/Student/dependency locks, complete V1 snapshots, completeness check, receipt and atomic cleanup of the selected Student's Attendance records, enrolments and profile. Preserve shared Class/lesson/session/Note/Teacher and other Students. Add one set-based audit insert within the same transaction. Recovery remains 90 days and does not become full erased-Attendance recovery. |

## Verification

All data are newly seeded local `qa-*` fixtures. SQLite uses real foreign keys and transactions; PostgreSQL uses migrated in-memory PGlite. The API handlers are actual source with fixture authentication actors. Browser checks use the actual Home/React/UI components and actual local APIs; they do not establish staging login, Hyperdrive or external-provider behavior.

- API and component coverage: Main Admin, Teacher owner and saved FIXED/TEAM member, Teacher View, unauthorized Class/role rejection and write-time revocation; 1/63/200 IDs, duplicate enrolment, preserved other-Class/CLOSED history, Archive vs delete, OPEN cleanup/late rollback, dependency isolation, lost/timeout responses, repeated clicks, pending reload, recovered identity replay and safe retry.
- Actual component callbacks cover page selection/unselection, filter/Class reset, progress, automatic modal closure, confirmed counts and stale GET/POST protection including newer Archive/Restore.
- Browser evidence covers both roles, all applicable list entry points, and all four operations with 1 and 63 Students, desktop 1440×1000 and mobile 390×844. Screenshots wait for the existing navigation layout transition; no horizontal page overflow. Processing response delays are deliberately 200/350ms in the **QA HTTP fixture only**, so intermediate 32/63 progress can be inspected; these delays are excluded from API processing timings.
- Full tests/build: 1218 passed, 0 failed/skipped (including build). Lint: zero errors, two inherited warnings. Separate build, diff check and conflict-marker scan: passed.

[Measurements, screenshots and raw evidence](qa/student-bulk-operations/README.md).

## Release status and limits

Source implemented; local verification recorded above. This branch is for an **OPEN Draft PR**. CI must be recorded from its actual run; local tests are not a CI or staging result. No merge, deploy, real Student enrolment/archive/removal, real migration, Zoom or Calendar operation.

Not verified: real PostgreSQL multi-connection/Hyperdrive lock latency, real network/Worker limits and staging/mobile devices. PGlite serializes its fixture transactions, so its concurrency tests prove rollback/receipt contracts rather than production deadlock performance. Physical-device and real staging QA require separately approved synthetic records. Existing #207 receipt/recovery schema readiness still blocks deletion if missing; this change introduces no migration and does not apply those earlier migrations.

## Reproduce

```sh
npm ci
npm run lint
npm test
npm run build
node scripts/verify-student-bulk-browser.mjs
node scripts/measure-student-bulk.mjs work/performance-after.json --after
```

Use Node 24 and a compatible `sqlite3` CLI for the existing full suite. The browser script defaults to `/usr/bin/chromium` and blocks every non-loopback request. To reproduce the before samples, check out the baseline in a separate worktree, install/link the same locked dependencies, copy `scripts/measure-student-bulk.mjs` there and run it without `--after`. Run before and after sequentially without concurrent tests/builds; fixture setup/compilation is excluded, app GET refresh is timed separately, and every case has three fresh samples.
