# Attendance and report simplification — 13 Oct 2026

Requirement confirmed by the user's current implementation request. Source implementation and **local** QA are complete; CI is a separate GitHub status. Staging deployment and real staging QA are **NOT RUN**. No merge, deployment, real migration, historical conversion or live provider operation is part of this work.

Baseline: freshly fetched `origin/main` `f8c97fc48c52741cec9203443e38e16ea1a908bf`. Branch: `feature/attendance-monthly-exports`. Notion Current Requirements/Progress/AI Workflow were read. Main already contains the shared-Class workflow, QR enrolled-student selection (#210), cross-account refresh (#208), compact date controls (#189/#195), and report/PDF work (#175/#183). Older open #58/#176/#179 work is not imported; #58's legacy timetable layout differs from the current capture export. Current date controls and provider/import/cancel/restore product paths are retained. Non-month ranges retain summary/detail tables and Class-to-History actions; student range PDFs also start each student on a new page.

## Behavior and files

- `app/api/app/route.ts`, `lib/attendance-status.mjs`, `lib/attendance-report-summary.ts`, `lib/shared-session-projection.ts`: only Present/Absent may be submitted; OPEN Pending remains; Finalize fills the authoritative roster's unmarked entries with Absent. Legacy Leave projects to Absent and Late to Present. Raw persisted values, QR source/timestamp and correction audit remain. Read projections carry `raw_status` and stable occurrence identity. Notes-only History edits send no status changes. Finalize writes recheck OPEN to avoid a delayed request inserting new CLOSED records.
- `lib/monthly-attendance.mjs`, `components/monthly-attendance-table.tsx`, `app/page.tsx`, `app/api/reports/pdf/route.ts`: shared effective CLOSED snapshot projection, 28/29/30/31 columns, identity deduplication, stable date/start/end/occurrence order, each same-day lesson retained. Same-start occurrences receive readable Lesson 1/2 labels. All renders complete tables; Class Notes and expandable lesson times are provided. Current students/classes with no completed attendance have empty cells. Historical students remain after archive/withdrawal. Teacher records remain Class/team scoped.
- `lib/class-roster-report.ts`, `lib/class-roster-order.mjs`: current ACTIVE Class/enrolment/student roster, separate from historical attendance. Same identity ordering for page, PDF and XLSX. Class Student List exposes class/name list only; database Level stays intact.
- `app/api/reports/excel/route.ts`, `lib/class-roster-xlsx.ts`, `package.json`, `package-lock.json`: true XLSX; All/single Class authorization; safe unique worksheet names; strings are strings, including formula-like names; empty worksheets retained; font/border/row height/width/wrap/frozen header/print area/repeated print rows. ExcelJS 4.4.0 is the new runtime dependency; existing dependency versions are unchanged.
- `components/export-file-button.tsx`, `components/teacher-timetable.tsx`: shared red PDF/green Excel SVG icons, tooltips/aria labels, visible keyboard focus, 44px targets, independent loading/error/retry and synchronous duplicate-click lock. Export URLs fix identity/month/range before awaiting the response. Timetable content/parameters/naming/capture service are retained.
- `lib/report-pdf-renderer.mjs`: landscape monthly grids; portrait rosters; measured CJK/English wrapping, intact ordinary rows, repeated continuation titles/headers, explicit segmentation of Notes exceeding one page, date repeated for continued Notes, page margins and date grid borders. Font stays readable; pagination is used rather than unlimited shrink.
- `lib/student-bulk-removal.ts`: only the returned attendance count/rate compatibility projection is aligned; removal and recovery product rules are unchanged.
- Runtime/component/auth/worker tests and `scripts/verify-monthly-reports-browser.mjs` exercise real handlers/components. Superseded Leave/old report source-string assertions are retired in favor of runtime validation. `scripts/test-teacher-updates-browser.mjs` uses the newly accepted Absent action in its synthetic cross-account test.

The complete changed-file list is in [changed-files.txt](changed-files.txt).

## Validation

- Full `npm test` (includes verified build): **1198/1198 PASS**, no skips.
- Focused report/date/API/History/authorization/XLSX/native worker tests: see [validation.txt](validation.txt).
- `npm run lint`: **0 errors**, two existing application warnings (`editAttendance`, Zoom Import `selectedMeetings`).
- Separate `npm run build`, `git diff --check` and tracked conflict-marker scan: PASS.
- Actual migrated in-memory SQLite and PostgreSQL/PGlite: Main Admin/Teacher A/B, FIXED/TEAM, All/Specific, direct unauthorized PDF/XLSX/Student requests, archived/withdrawn historical roster, History correction to refreshed API/PDF, QR provenance. Native workerd generates a real XLSX successfully.
- Date component tests retain Today/Week/Month/custom and Malaysia defaults; report model covers 28/29/30/31 days, Pending/unknown/OPEN/future/Cancelled/replaced exclusions, same-start lessons, duplicate rows, and separate homonymous identities. Export component tests cover captured URL, repeated clicks, independent state, error/retry and invalid MIME.
- Chromium uses actual Home/Reports, authenticated local handlers, real Tailwind CSS, Main Admin and two isolated Teacher accounts at 1440px desktop and 390px mobile. Actual page buttons download all artifacts below. No page-width overflow; horizontal table scroll retains the first column; keyboard focus works.
- Actual Timetable browser regression also passes: normal/wide/dense/short exports retain their existing content, params and filename flow. All 18 pages (1/1/12/4) were rendered and reviewed; [artifacts](evidence/timetable/) and contact sheets are included.
- The retained cross-account browser test uses actual authenticated API + native workerd DO + isolated Chromium. A/B updates, draft retention, Finalize/CLOSED and old QR rejection pass. Local timing samples are in [cross-account-browser.json](evidence/cross-account-browser.json); they are not staging latency claims.

## Actual artifacts and visual review

All data are locally synthesized from `tests/support/cross-account-runtime.mjs`, using repository SQLite migrations. Calendar and Zoom dependencies are fakes; outbound browser requests are restricted to loopback. These are implemented UI screenshots, not a design preview.

- [Class Attendance PDF](evidence/class-attendance.pdf): **17 pages**, landscape, 67 historical rows in each of two Classes, an empty Class, same-day Regular/Extra/Replacement, equal starts, long CJK/English names and Notes spanning pages.
- [Student Attendance PDF](evidence/student-attendance.pdf): **1 page**, target Student's two authorized Classes only, all same-day lessons and readable time labels.
- [Class Student List PDF](evidence/class-student-list.pdf): **5 pages**, current roster only, two populated Classes and one empty Class, repeated Student header and one Current roster note.
- [All Classes XLSX](evidence/all-class-student-list.xlsx), [single-Class XLSX](evidence/single-class-student-list.xlsx): reopened by ExcelJS. All has three worksheets, single has one. Contents, safe worksheet names, column width 65, name wrapping, rows 1–4 frozen, `A1:A…` print area and repeated print rows 1–4 are verified. Formula-like strings, duplicate/truncated/illegal worksheet names and homonyms are additionally covered by generated-workbook tests.
- All **23 PDF pages were rendered with Poppler and visually inspected**. The initial overwrapped monthly marker layout was fixed, then regenerated. Final review found no clipping/overlap; complete month columns, intact ordinary attendance rows, continuation headers and long Notes are present. [Every rendered page](evidence/pdf-pages/) and four contact sheets are included.
- [Main Admin Class](evidence/qa-admin-class-attendance.png), [Student](evidence/qa-admin-student-attendance.png), [Class Student List / PDF+Excel](evidence/qa-admin-class-student-list.png).
- [Teacher A Class](evidence/junwei-class-attendance.png), [Student](evidence/junwei-student-attendance.png), [Class Student List](evidence/junwei-class-student-list.png).
- [Teacher B Class](evidence/ngck-class-attendance.png), [Student](evidence/ngck-student-attendance.png), [Class Student List](evidence/ngck-class-student-list.png).
- [Mobile Attendance](evidence/junwei-mobile-attendance.png), [mobile Class Student List](evidence/junwei-mobile-list.png); Admin/Teacher B mobile captures are also included.
- [Reopened XLSX inspection](evidence/excel-inspection.json) and per-sheet PNGs render parsed workbook cells/styles in Chromium. **Native Excel/LibreOffice application and print-dialog QA is NOT RUN** because neither application is available. These screenshots are not claimed to be native Excel.

## Remaining verification and configuration

CI must be checked on the exact Draft PR head. Staging is not deployed, and staging browser/provider QA is not claimed. No safe staging session/database origin was configured for this task. Native spreadsheet application/physical print QA remains pending. Standalone TypeScript remains failing in existing areas: baseline 35 diagnostics, final 34, no new diagnostic categories or report/export errors. No unrelated Zoom/provider type repair is included.

No new database schema, migration or environment binding is required. Existing Workers nodejs_compat and dependencies must be installed during the later approved build. No real migration is needed for Leave compatibility. CJK PDF uses the existing STSong Type0 approach; actual Poppler rendering is checked, other native PDF viewers/printers remain to be verified on staging devices.

The designated chat output path `/codex/browser/projectless/0017-brightpath-class-student-list-excel-pdf-main-adm/output` is not writable in this attached executor (`EACCES` creating `/codex`). Actual generated evidence is therefore committed alongside this QA report for review through GitHub. Screenshot/artifact generation itself succeeded.
