# Reports V2 — implementation and local QA evidence

## Source and scope

- Approved request: Reports Home → Configure modal → Run → independent Results page, four admin reports / three teacher reports, scoped PDFs and actual teaching records.
- Verified `origin/main`: `53c2b35ea9b3b0c86a50935be4098b1cc583a22c`; fetched successfully before branch creation on 2026-10-20.
- Independent branch: `feature/reports-v2`.
- Latest Notion Current Requirements, Decision Log, QA Evidence and Change Impact pages reviewed before editing. The user's approved V2 request supersedes the old tab/week UI, class-name roster search and Class-default teacher summary.
- Impact: Reports navigation/read projections/PDF only. QA map RPT-01–06, HIS-02/03, STU-05, LES-02/03. No schema migrations, attendance/enrolment mutation, lifecycle changes, provider calls or deployment.

## Implementation

`/reports` and the existing sidebar Reports entry show role-based cards. Configuration uses the existing Radix dialog, close/Escape/focus handling, labelled controls, MYT month defaults and per-account/role retained filters. Run navigates to `/reports/results`. Results have loading/empty/error/retry states, Back navigation, full-report and group PDF controls. Tables scroll inside their containers on mobile.

The new authenticated `/api/reports` read API supplies options and a report snapshot. V2 PDF dispatch is opt-in (`/api/reports/pdf?v=2`). UI and PDF use the same server snapshot/aggregation. Legacy report PDF and workbook URLs retain their contracts; Student List no longer presents workbook/CSV controls. Existing `/?view=reports` navigation is recognized.

Student List reuses the existing current active roster loader, deterministic student-ID ordering/deduplication and authorization. Name matching is partial and case-insensitive, across every authorized matching class, intersected with Class. Same-name different IDs remain separate. Empty search results never fall back to an unrelated roster. Empty classes are retained when no search is entered. Month remains metadata.

Class/Student reports reuse the monthly attendance table, mark normalization and expandable Lesson Times. The V2 projection shows class-scoped lesson-number columns, saved occurrences/actual times, and blank future/open/unrecorded cells. It combines current roster identities with closed historical attendance identities. It does not materialize or mutate lessons. Legacy date-grid reporting/history helpers are unchanged.

V2 fulfilment uses the exact same-class `replaces_lesson_id` → Regular relationship. A completed Replacement supersedes its exact Regular once, including a source in a different month; unlinked records are not guessed from dates. Extra is independent. The persisted original and attendance history remain intact.

Teacher V2 replaces the old Class-default summary **only in the new flow**. It uses `COALESCE(attendance_sessions.teacher_id, lesson_instances.teacher_id)` and never fans out a Class's teaching team. Eligible CLOSED occurrences contribute one completed lesson, scheduled minutes and distinct Classes. Cancelled/open/future/excluded source rows do not inflate totals. Teachers with no records show zero totals. Scheduled minutes are explicitly not verified payroll or clock-in hours. Missing actual teacher data is not guessed or backfilled.

Authorization is server-side: effective authenticated role, Class owner/team scope, and selected entities. Temporary lesson participation is not Class authority. Teacher Attendance is rejected for Teacher data and PDF requests. Group export first generates the original authorized/filter-scoped snapshot, then requires membership of the requested group. It cannot replace the active search/Class/Student filters with a broader scope.

## PDF implementation and inspection

Reused the custom established PDF renderer, Helvetica and the STSong CID/CJK encoding/Unicode mapping. Added wrapped repeated table headers and page numbers. Student List uses A4 portrait; attendance/teaching tables use A4 landscape. Wide matrices paginate horizontally in ten-lesson bands and repeat the name column. Each independent group starts a new page. Rows wrap and ordinary rows remain together; the existing oversized-text continuation behavior is retained.

Synthetic fixtures contain 72 students, homonyms, English/Chinese/mixed long names, 23 completed occurrences per Class and zero-record teachers. All generated PDF pages were parsed by PDF.js for A4 dimensions, text margins and page numbers. First, continuation and final pages were rasterized with Poppler; representative rendered pages were visually inspected. Chinese glyphs, wrapped names/rows, repeated headers, group boundaries and blank/empty cases were checked in actual PDF bytes/renders, independently of frontend CSS.

`evidence/pdf-checks.json` records all nine generated PDFs (complete and individual); the large Class fixture deliberately spans 39 readable A4 pages. `evidence/checks.json` records actual authenticated Main Admin/Teacher Chromium runs. Binary fixtures contain synthetic local data only.

Reproduce with Node 24+, installed project dependencies, local Chromium and Poppler (`pdftoppm`):

```sh
node scripts/verify-reports-v2-browser.mjs
node scripts/inspect-reports-v2-pdfs.mjs
```

Default output is `work/reports-v2-evidence`; `QA_OUTPUT_DIR` overrides it. The browser harness uses actual components, server handlers, session authentication and SQLite fixtures, blocking external network requests. Postgres behavior is separately tested with PGlite.

## Validation

- Focused report/compatibility tests: **46/46 PASS**, including real SQLite and PGlite/Postgres SQL and server permissions.
- Full `npm test` (production build + repository tests): **2,067/2,067 PASS**, 0 failures (644.14 seconds for the test phase).
- Chromium: **PASS**, actual Main Admin/Teacher cards, modal Cancel/Close/Escape/focus, Run/Back, saved filters, partial/homonym searches, empty/error/retry states, responsive 390px layout and full/group PDF downloads. No external network/provider calls.
- PDF: **9 files / 89 pages PASS**, A4, text-margin and page-number checks; representative first/continuation/final pages rendered and visually inspected. See machine-readable evidence and synthetic PDFs.
- Lint: **PASS**, 0 errors; 2 existing unused-variable warnings (`editAttendance`, `selectedMeetings`).
- Standalone `tsc --noEmit`: **baseline failure**, the same 36 errors by file/code/message on a clean archive of the exact base and this feature. **0 new errors**; comparison evidence is included.
- Diff/conflict scans: **PASS** (no whitespace errors or unresolved markers). PDF fixtures are correctly treated as binary by their local `.gitattributes`; PDF xref whitespace is not altered.
- Separate final `npm run build`: **PASS** (production Worker/client assets and both Reports routes).

Changed-file manifest: [files-changed.txt](files-changed.txt). Early full-suite run found three stale source assertions about the superseded inline Reports UI; those were replaced with V2/current-roster/shared-snapshot contracts. Existing lifecycle and legacy PDF guards remain covered.

## Staging and release gates — NOT RUN

No staging or production deployment, merge, migration or provider write was performed. Local synthetic QA and source/CI checks do not establish staging acceptance.

After Draft PR review and CI, obtain explicit staging deployment approval, deploy the reviewed SHA, then test real Main Admin and Teacher accounts (including effective Teacher View):

1. Cards/modal keyboard focus/Close/Cancel/Run/Back, retained filters and MYT month rollover on desktop/mobile.
2. Current roster name search, same student across Classes, homonyms, empty Class/no-match search, Class intersection, and removed/archived histories.
3. Multiple weekly slots, multiple enrolments, exact Regular/Replacement source across month boundaries, independent Extra, future/open/cancelled/unrecorded cells; verify no data changes.
4. Actual teacher attribution in multi-teacher Classes, CLOSED occurrence summaries, scheduled duration, cross-month Replacement deduplication and zero-record teachers. Persisted null actual-teacher data must not be invented.
5. Full and individual PDFs with identical authorized filters; direct foreign Class/Student/group and Teacher Attendance access must fail for Teachers. Temporary lesson participation must not grant roster/history access.
6. Review all four PDFs in the actual supported browser/native PDF viewers, including Chinese/English/long names, many lessons, repeated headers, row continuity, page numbers and predictable month filenames. Existing CID fonts rely on viewer CJK support; verify the real target viewers.
7. Confirm Attendance History, Class Detail, Zoom identity/approval/cancel/restore and Calendar remain unchanged. This feature makes no provider requests; any provider smoke check is a separate approved staging QA gate.

Next gates: Draft PR review → CI → approved staging deployment → real role QA → user approval → release. Never mark deployed or staging-QA-passed from this local evidence.
