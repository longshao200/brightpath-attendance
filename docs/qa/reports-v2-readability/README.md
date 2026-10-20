# Reports V2 readability and inline loading

Baseline: GitHub main `7b8519821564a186ed85e96af6c77bd443c1bd0b`, fetched before coding on 2026-10-20. Branch: `feature/reports-v2-readability`.

Read the live Notion Current Requirements, Decision Log and QA Evidence Register, plus the checked-in Change Impact/Regression map. This user's follow-up supersedes the earlier Student Class and Health Status configuration controls and Teacher report presentation. Screenshots informed the wide calendar/card spacing; no accessible video accompanied this message.

## Change impact and invariants

- Teacher Attendance remains Main Admin only. Each Teacher retains monthly Completed Lessons / Teaching Hours / Classes Taught. Completed (default), Needs Review (Cancelled/Replaced/Rejected, Open, Unrecorded) and All Records filter the displayed records and PDF, never the summary calculation. Six readable columns use formatted dates/times and the linked original Regular date for Replacement; internal IDs are keys only. Excluded completed occurrences and Upcoming remain available under All Records. Existing actual-session Teacher attribution, scheduled minutes, zero-record Teachers and exact source fulfilment remain unchanged.
- Class Attendance adds read-only active Weekly Slot weekday/time subtitles (deduplicated, started by the selected month; legacy fields only where no V2 Slot exists). No schedule is invented, modified or backfilled. The collapsible notes list reads each eligible completed Attendance Session once, preserving its actual date/type and saved text; empty notes/classes show No Lesson Note. Notes and schedule metadata never enter Class PDFs.
- Class and Student screen calendars use all valid selected-month dates with the existing eligible P/A marks, including multiple marks per date. Student screen calendars are a separate projection; existing Student PDF matrices/Lesson Times stay compatible. Removed Student Class and Health Status controls are reset on new Run requests, including older saved/bookmarked filters; legacy explicitly scoped API/PDF links remain authorized and compatible. Student results group by Student, with authorized Classes as rows. Health always runs All classifications through the new UI; donut/ranking/threshold/insufficient-data logic stays unchanged.
- Reports use available width beside the existing Sidebar. Compact calendars fit without horizontal scroll at 1024/1280/1440/1920px; phones retain sticky readable identities, 44px touch targets and internal date scrolling. Chinese/preferred names supplement Class screen row names without rewriting historical snapshots or PDF names.
- The existing Sidebar markup is extracted once into ApplicationSidebar and reused for authenticated pages and the safe bootstrap shell. Unknown access shows branding/skeletons only; no cached role or protected content. Warm refresh retains the page and navigation, shows Updating inline, and preserves single-flight/version fencing. Failures show an inline retry; authoritative 401 clears protected state. Role-context changes clear prior identity data before authoritative reload. Run/Back and browser history retain the normal application shell and the original report workflow.

Direct consumers: Home/app navigation and loading UI; Reports V2 configure/results; read-only report service; shared attendance table (opt-in compact layout); Teacher PDF sections. Conditional regression scope: global navigation, auth/Teacher View, legacy exports and report consumers. No Attendance recording, Zoom/Google provider, Class Model V2 write behavior, schema, migrations or recovery/data mutation changes.

Applicable acceptance QA IDs: RPT-01–06, HIS-02, AUTH-01–03, RF-01–04. These IDs do not imply real staging PASS.

## Local validation and retained evidence

**Final local results:** focused tests PASS; full `npm test` **2,108/2,108 PASS**, 0 failures/skips (379.76s); separate production build PASS; lint PASS (0 errors, 2 existing warnings); 16 Chromium checks PASS with 0 browser errors/provider calls; all 321 pages across 8 PDFs PASS; diff and conflict scans PASS. TypeScript remains at the identical 39 baseline diagnostics, not a TypeScript PASS. Commands:

- Focused: `node --test tests/reports-readability.test.mjs tests/reports-v2-runtime.test.mjs tests/attendance-health.test.mjs tests/app-refresh-performance-runtime.test.mjs tests/post-qa-recovery.test.mjs tests/staging-zoom-slot-regressions.test.mjs tests/session-presence-layout.test.mjs`.
- Full: `npm test` (build plus all tests); separate `npm run build`; `npm run lint`; `git diff --check`; conflict-marker scan.
- Browser: `node scripts/verify-reports-v2-browser.mjs` bundles actual Home/Reports components and uses real authenticated synthetic SQLite read/PDF handlers. Settings transport is mocked. Checks both roles, all five permitted reports, all/specific Students, clearing removed filters, desktop fit/mobile scrolling, multiple Weekly Slots, notes, Teacher views/PDFs, Run retaining the same Sidebar DOM node, slow/failed refresh and expired-session safety.
- PDF: `node scripts/inspect-reports-v2-pdfs.mjs` parses every exported page, checks margins/page numbers/date headers/retained marks, renders representative pages, checks readable Teacher output and confirms Class PDFs exclude UI-only notes/schedules. Class PDFs deliberately stress 23 lessons on one date; unusually tall rows are synthetic stress data, not a typical timetable.
- Standalone TypeScript was compared to a clean archive of baseline main: 39 diagnostics on each, with identical normalized file/code/message sets (0 new). This is an existing baseline failure, not a TypeScript PASS.

Browser, PDF and TypeScript comparison summaries are retained beside this file. Generated screen/PDF artifacts live under `work/reports-v2-evidence/`; representative screen and PDF images were visually reviewed. Existing sqlite3 test tooling is workspace-local under `/workspace/test-tools`; loopback browser/full tests run with the required execution permission. The first full pass exposed stale expectations about refresh loading, fetch syntax and the old loading message; those were updated to retain the auth/fetch safety contract, with an added behavior test for pending refresh and 401.

Notion writeback is pending: the earlier request to publish QA details was rejected by automatic approval review and no new authorization was provided. This task performs Notion reads only; evidence is retained in this PR.

## Real staging/provider handoff — NOT RUN

No merge, deployment, production migration or real provider write was performed. After PR review/CI and separately authorized staging deployment, bind the actual deployed SHA, MYT timestamp and real Main Admin/Teacher role to observed/expected evidence:

1. Admin Teacher report: zero-record Teachers, each view, cancelled/open/unrecorded, readable Replacement source date, unchanged summary totals and per-Teacher/overall PDF; Teacher direct requests remain 403.
2. Class: single/multiple/disabled/future-start Slots, legacy fallback, empty Class, bilingual/withdrawn identities, actual Replacement/Extra dates, same-day records, saved/blank notes and unchanged Class PDF.
3. Student: all/specific Student, multi-Class enrolment and historical records, same-name IDs, stale prior Class filter, unchanged PDF permissions and exports; full date calendar fits desktop and scrolls internally on mobile.
4. Health: only month/Class controls, old saved status reset on Run, all three classifications, weighted donut and existing ranking/insufficient-data rules.
5. Bootstrap, Run/Back, browser Back/Forward, ordinary navigation, delayed refresh, error/retry, logout, expired session, and Enter Teacher View/Return Admin. Current same-identity content must stay visible while refreshing; protected content must be cleared on auth/identity change.

Next gate: review exact draft diff and CI, then separately authorize staging. Local evidence is not staging acceptance.
