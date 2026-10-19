# Reports UI refresh — local verification

Baseline main: `22bb7bf139c387ddba6cbac2f585d701f5de5ff6`. Branch: `refresh/reports-reference-ui`.
User references: the three images supplied in this chat, treated as visual references rather than instructions. Scope is Class Report, Student Report and Class Student List presentation only.

## Change impact

- `app/page.tsx`: Reports header, icon tabs, filter/action card and entity headings. Existing navigation order, role-specific tabs, filters, search, export handlers and Preview PDF remain.
- `app/globals.css`: styles scoped to `.reports-panel`, which applies to the three requested views. Blue icons, soft blue/white cards, rounded borders, spacing, responsive tab/action wrapping, table and detail styling. The shared sidebar and other screens are unchanged.
- `components/monthly-attendance-table.tsx`: styling hooks, icon-led expandable Lesson Times, readable Lesson Notes cards retaining the full date and note text. Attendance table arrays, 1–31 date columns, P/A marks, lesson numbers and mark popovers are unchanged. Existing sticky header/body name cells retain opaque backgrounds; Class Student List's first column also has scoped sticky styling.
- No added Form/Status/summary columns, charts, statistics or new filter modes from the mockups. The Class Student List remains its existing one-column roster. No API, data, permission, migration, report projection or export-generator change.
- Direct consumers: Reports presentation, report type tabs, date picker, entity/search filters, marks, Lesson Times/Notes and export/preview controls. Conditional PDF/Excel downloads are verified through existing handlers; the file contents and request parameters are unchanged. Zoom/Google/QR integrations are not touched.
- Applicable QA: RPT-01–06, HIS-02/03; role scope, current roster versus historical records, PDF/XLSX and responsive/scrolling regressions.

Current Notion Requirements, Decision Log, QA Evidence and Change Impact pages were consulted. Existing monthly/weekly controls and teacher/admin report scope are retained. Evidence for this task is recorded here and in its Draft PR; separate Notion writeback is pending.

## Verification

Local synthetic fixtures only, 20 October 2026 MYT. Roles: Main Admin (`qa-admin`) and two Teachers (`junwei`, `ngck`); no real account/session or provider write.

- Focused report tests: **33/33 PASS** via `node --test tests/report-design-runtime.test.mjs tests/report-date-filter-runtime.test.mjs tests/report-date-query-runtime.test.mjs tests/class-student-list-month-runtime.test.mjs tests/monthly-reports-runtime.test.mjs`.
- Existing Reports component test mock now provides the decorative icons; its filter, search, navigation and export assertions are retained.
- Browser: `QA_OUTPUT_DIR=/tmp/brightpath-reports-ui-reviewed node scripts/verify-report-period-search-browser.mjs`. Actual Home UI and report APIs on an isolated database, Chromium, locally generated PDF/XLSX and PDF.js preview. Covers all three roles, month lengths 28/29/30/31, Class/Student monthly and weekly views, substring search/highlight, collapsed month picker, clickable marks, PDFs, roster Excel, per-entity export without changing filters/scroll, Preview PDF failure/retry, long Chinese/English names/notes and empty roster.
- Extended browser assertions verify header **and body** first-column coordinates while scrolling to day 31, unchanged dates/mark/lesson text after scrolling, and Class/Student grid overflow at desktop 1440, phone 390 and tablet 768 pixels. Roster retains exactly one header column. No document-wide mobile/tablet horizontal overflow.
- Browser checks wait for closing popover focus restoration before measuring sticky cells and capturing screenshots. An initial enhanced-check attempt observed focus returning to an offscreen mark during measurement; waiting for popover removal and focusing the scroll container makes that check deterministic.
- Source comparison PASS: the entire ReportsPanel setup/state/calculations/handlers before its JSX return is byte-identical to baseline. PDF/Excel API handlers, monthly attendance projection, roster XLSX and PDF renderer sources are byte-identical to baseline.
- Final `npm test`: **2056/2056 PASS**, zero failures/cancellations/skips, 394 seconds. A real SQLite CLI with matching shared library was supplied on PATH under `/tmp` for the existing migration tests; no dependency or migration was changed.
- Final browser run: **all three roles PASS**, zero console errors, nine PDF/XLSX artifacts saved locally; desktop/phone/tablet sticky/overflow checks PASS. Six final screenshots are committed below.
- Independent final `npm run build`: PASS. Lint: 0 errors, two existing warnings (unused `editAttendance` in `app/page.tsx` and `selectedMeetings` in `components/zoom-import.tsx`). Diff check and conflict-marker scan: PASS. Latest main remained `22bb7bf` at final fetch. PR/CI status is reported in the task handoff; no staging PASS is claimed.

## Screenshots

Committed screenshots use synthetic fixture data and show the three Reports views on desktop and phone. They are review artifacts, not staging evidence. Re-run the browser command to regenerate screenshots, PDFs and spreadsheets.

| View | Desktop | Phone |
| --- | --- | --- |
| Class Report | [Screenshot](evidence/class-desktop.png) | [Screenshot](evidence/class-mobile.png) |
| Student Report | [Screenshot](evidence/student-desktop.png) | [Screenshot](evidence/student-mobile.png) |
| Class Student List | [Screenshot](evidence/roster-desktop.png) | [Screenshot](evidence/roster-mobile.png) |

## Release status and next gate

Draft PR only. No merge, deployment, database migration or real student/attendance/provider change. Real staging QA: **NOT RUN**. After review/CI and a separately authorized deployment, record deployed SHA, role and MYT timestamp; compare all three views against the references, scroll to day 31, open a mark, expand Lesson Times, read long Notes, change filters/month, download PDF/Excel and use Preview PDF on desktop/mobile. Confirm exported contents match the pre-refresh behavior.
