# Reports periods/search and Student bulk reconciliation

Source implementation and local evidence. CI/staging/real QA are separate stages.

Base: `216e562f387c675265ed68b417f9761fd1de9a2b` (fresh successful fetch; clean starting tree). Branch: `feature/report-period-search-bulk-reconciliation`. Final head/PR/CI status are recorded on the PR and in Notion. Reviewed merged #207 (atomic deletion/Recovery), #214 (shared bulk), #213/#215 (Reports/XLSX) and #216 (QR/Recovery UI), and open PRs including #197; no duplicate implementation of those features.

## Implemented scope

Class/Student Attendance share Month/Week controls and the same date-grid projection. Month uses 28/29/30/31 civil dates; Week uses seven Monday–Sunday dates, including month/year boundaries, with full range titles. Default is the current Malaysia month; switching to Week selects today's Malaysia week. Navigation advances one selected period. These two reports have no Today/Custom options. History retains its independent quick/custom ranges; Teacher report content, controls, parameters and filename conventions remain unchanged.

Class grid rows are Students; Student grid rows are Classes. Sticky first columns and internal mobile scrolling, numbered P/A marks, chronological/tied occurrence identity and corresponding Lesson times share the PDF projection. Only effective CLOSED snapshots are counted. OPEN, unmarked, cancelled/replaced and future records remain blank; archived/withdrawn historical identities remain. History corrections keep using the existing update path.

Magnifier controls expand accessible search/clear inputs. Full displayed names use case-insensitive literal substring matching; only the matched text is highlighted. Class Attendance/List search Class names; Student Attendance searches Student names. Names do not replace stable identities. Search preserves date/selection state. Authorized server projections are filtered using the same matching rule; toolbar PDF and roster XLSX capture query/range/identity at click time. Single exports keep their target; authorization is independently revalidated. Export downloads preserve the page.

## Reconciliation findings and fixes

The supplied screenshots do not establish the original production batches' outcomes or the exact operational failure. No production database/log access was used. Reproduced code defects:

- Three failed foreground checks ended verification. It did not continue after list/dialog unmount. A tab-local journal was the only record for reversible operations.
- Enrol/Remove/Archive checked the latest desired state without a committed operation receipt. A later Archive/Restore could be confused with failure of the earlier operation.
- HTTP validation/authorization failures during a **status read** could be confused with a failed write. Permanent status authorization rejection is not a rollback proof.
- Browser `pending` flags cannot prove non-submission: another view may hold a stale snapshot. Older background callbacks can overtake a new retry; older frozen verification selections can double-count identities.
- Permanent compact confirmation included aggregates over the entire history of every affected Class, including a repeated roster count per session. This work is not needed to prove the operation outcome and was repeated by polling.

Reversible intents/outcomes now use the existing `audit_logs` table: actor/account, effective role/Teacher context, exact sorted Student selection, mode/Class and operation identity are frozen. Capture commits in the same transaction as the writes. Same-operation replay cannot re-enrol after a newer Remove or reapply Archive after Restore. Known rollback outcomes are persisted; uncertain COMMIT/delivery remains pending. SQL stays set-based; registration/capture use RETURNING to avoid redundant reads. PostgreSQL Archive retains its writable CTE.

New-protocol missing intents are fenced under the same actor lock before they can be reported as not accepted. Delayed original requests cannot execute after that proof; a retry uses a new operation only for verified unfinished identities. Mere absence of a receipt or a browser flag is not proof. Older journals keep their original protocol: no retroactive cancellation of an older unknown request. Desired current state may confirm older reversible goals; an archived/missing/unauthorized state does not prove an older enrolment failed. Unprovable legacy outcomes stay pending.

Permanent Remove reuses #207's atomic dependency checks, snapshots, 90-day Recovery, audit and cleanup. Its actor-locked fence is included in the transaction validation. Success still requires the matching completed receipt and exact selected/recovered identity union. Compact status now reads the receipt and current selected identities, without full-history aggregates. Existing full results remain available. Counts update from the current local projection and one version-fenced authoritative refresh, including later background completion.

Foreground writes and necessary status work use Worker `waitUntil`; accepted reversible intents can resume under the same identity and transaction guards from authenticated status checks after interruption. Frontend verification continues with bounded requests/backoff (up to 30s between rounds), survives component unmount, and resumes from an account-scoped local journal after reload. It never resends an unknown mutation. Account/Teacher-view changes stop old callbacks/requests until the appropriate authorized context returns. Journal generation checks prevent an old result from replacing a newer retry. Progress/results/notifications deduplicate Student identities while preserving original selections for receipt verification.

UI reports confirmed-success/failed/pending counts, groups repeated errors behind expandable individual reasons, excludes success from retries and shows no manual “Check result” or result page. Existing confirmation and single-operation workflows remain. Teacher Class scope and Permanent permissions are not expanded.

No schema/migration, dependency, deployment workflow, QR/Recovery disclosure, Zoom or Calendar changes. The existing #207 receipt schema is still a prerequisite; missing schema cannot be bypassed or interpreted as successful deletion.

## Local validation

Final focused/full/build/lint/check counts are in [checks.json](evidence/checks.json). All tested data are synthetic. No real Student enrolment, archive, removal, recovery, check-in, migration or provider operation was performed.

- Actual SQLite and PostgreSQL/PGlite handlers: Main Admin, primary/saved TEAM Teachers and rejected roles/Class scopes; actor/relationship revocation, duplicates, homonyms, other-Class/history preservation, Archive versus Permanent, rollback/snapshot/dependency failures, pre-submit fencing, lost responses, repeated status outages, persistent resumption, restored/superseded identities, stale pending snapshots, account-context changes, safe retry and journal supersession.
- Actual component behavior: multi-page selection/filter reset, busy/double-click guard, progress, automatic dialog completion, unique partial counts/disclosures, same Month/Week grid, letter/digit/case/middle-name matching, exact highlight, empty/clear states, preserved date/identity and export parameters. Physical IDs are never replaced by names.
- [Reports browser evidence](evidence/reports/evidence.json): actual authenticated Home/Reports/History React + migrated local SQL + actual handlers, Chromium at 1440×1000 and 390×844 for Admin and two Teachers. External requests blocked, Calendar/Zoom mocked. All/Specific, all month lengths, sticky/contained tables, lesson popovers, search/no-match, frozen search export, shared week controls/grids, export/page preservation and independent History Custom tested.
- [Bulk browser evidence](evidence/bulk/browser-evidence.json): actual Home/components/handlers and local SQL, both roles, 1/63 and all applicable entry points. Deliberate 200/350ms response delay exposes busy/progress and is excluded from API time. One 63-Student Archive commits, loses its response, fails six status responses, leaves the Student page and confirms on the seventh check with **one mutation**. Reload verification sends no new deletion. The final isolated 24 feedback samples span 10.4–21.1ms. A concurrent full-suite run had one 110.8ms Teacher Enrol sample; that CPU-contended attempt is retained, not hidden. Physical phones/loaded staging are unverified.

## Actual exports and visual review

[Class Month PDF](evidence/reports/class-attendance.pdf) (13 pages), [Class Week PDF](evidence/reports/class-attendance-week.pdf) (13), [Student Month PDF](evidence/reports/student-attendance.pdf) (1), [Student Week PDF](evidence/reports/student-attendance-week.pdf) (1). Additional search PDFs: Class (6) and Student (1); roster PDF (5). Total **40 pages rendered** with PyMuPDF, bounds checked and all pages visually reviewed in contact sheets plus full-size samples. Week covers 28 Sept–4 Oct 2026 in this fixture, with multi-lesson marks and readable tied Lesson 1/2 times. Long names/notes, Chinese, continuation headers, empty Class and page boundaries checked. [Every rendered page/bounds/text](evidence/reports/pdf-pages/pages.json).

Actual single/all roster workbooks were reopened with ExcelJS. [Inspection](evidence/reports/excel-inspection.json) confirms identity-sorted lists, 1/3 safe sheets, text cells, width 65, wrap, freeze 2, repeated print rows 1:2 and print ranges. Inspection PNGs render actual workbook cells/styles; this is not native Excel UI QA.

Representative actual implementation screenshots:

- [Class search](evidence/reports/qa-admin-class-search.png)
- [Student search](evidence/reports/qa-admin-student-search.png)
- [Mobile Week](evidence/reports/qa-admin-class-week-mobile.png)
- [Pending verification](evidence/bulk/MAIN_ADMIN-archive-pending.png)
- [Per-page PDF renders](evidence/reports/pdf-pages/)

## Performance method and evidence

[Before](evidence/performance/before.json) / [final after](evidence/performance/after.json): same host/Node 24.19, independent migrated local SQLite and in-memory PostgreSQL/PGlite fixtures, 1/5/25/63 Students, four modes, three trials each. Seed/compile excluded; client dispatch yield/batching included; authoritative full refresh measured separately. Benchmarks run without concurrent build/test/browser tasks. No query/network delay is injected. These are local API/SQL timings, not production/Hyperdrive benchmarks.

[Lost committed response matrix](evidence/performance/lost-response.json): actual handlers/SQL, one fresh sample per engine/size/mode. Only one committed mutation response is dropped. Counts include mutation and verification requests; successful identities are not resubmitted. Reversible recovery includes its existing 100ms first verification backoff. Longer repeated outages/page navigation are covered separately in component/browser evidence.

[Summary](evidence/performance/summary.json) records medians and statement/request counts. The main change is durable correctness and reduced confirmation work, not a claim that every happy path is faster: reversible receipts add fixed transaction work. Happy-path HTTP request counts remain 1 for 1/5/25 items and 1 for 63 Archive/Permanent or 2 for 63 Enrol/Remove; no per-Student request fan-out. Final measured values and regressions are retained in the summary.

## Stage limits

Source/local validation: implemented and evidenced. PR CI: see PR/Notion; not represented by local tests. This agent did not merge or deploy. Staging deployment/QA, original screenshot batches, real PostgreSQL/Hyperdrive latency, real Worker lifetime/interruption and physical phones/assistive technology are **not verified**. Unknown outcomes remain pending when authoritative data/authentication is unavailable; this is not reported as success or failure. `waitUntil` follows platform lifetime limits, with persisted intent/outcome permitting later authenticated resumption/verification.

Extra standalone `tsc --noEmit` fails in both exact base and this source with the same 35 pre-existing diagnostics (line offsets and union display order normalized), including unrelated Zoom and database generic typing. [Comparison](evidence/typecheck-comparison.json). No unrelated type fixes were included. This is separate from the requested lint, verified build and complete tests.

[Changed-file manifest](files.txt) includes production code, focused tests, local-only QA scripts and evidence. There are no production data-operation scripts in this delivery.

### 63-Student PGlite medians (ms)

| Mode | Before | After | SQL statements before → after | HTTP writes / checks after |
|---|---:|---:|---:|---:|
| enrol | 21.18 | 23.41 | 12 → 16 | 2 / 0 |
| remove | 19.01 | 21.92 | 12 → 16 | 2 / 0 |
| archive | 11.25 | 14.90 | 1 → 2 | 1 / 0 |
| permanent | 35.67 | 34.04 | 19 → 18 | 1 / 0 |

Archive/Permanent still commit atomically: no fabricated per-item progress before COMMIT. Enrol/Remove use 32/31 batches for 63 with at most two workers. Lost response needs one status request per affected batch; the matrix injects one lost response and records one check in each case. No mutation count increases. Fixed reversible recovery backoff dominates its ~100ms lost-response local time; permanent confirmation excludes that delay and no longer recomputes history aggregates. Real network/Hyperdrive bottlenecks remain unmeasured.
