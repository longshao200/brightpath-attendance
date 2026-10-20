# Reports and Settings UI follow-up

Source baseline: `950a1f3fbaa4fbcd5ec4bfbfea2fee3e4609bdc3` (GitHub main fetched 2026-10-20).
Task branch: `feature/reports-settings-ui`.

## Requirement and change impact

Checked live Notion Current Requirements, Decision Log, QA Evidence Register and Change Impact/Regression Coverage before implementation. This user's follow-up supersedes the prior V2 Student List search and Class Attendance lesson-number presentation; remaining report rules still apply.

- `/reports` and `/reports/results` reuse the existing Home application shell, Sidebar, role-aware navigation and mobile menu. All five results show Reports selected. Sidebar navigation leaves results using the existing view state; Back to All Reports preserves report parameters.
- Student List configuration exposes month and Class only, clears stale saved search on Run, and renders separate No. / Student Name tables per Class. V2 names combine English and preferred names when available. The optional roster projection leaves legacy callers and enrolment selection unchanged.
- Class Attendance alone uses actual calendar dates, including 28/29/30/31-day months, with P/A/blank. Each date collects all eligible exact lessons in stable time/identity order; multiple marks appear separately on screen and as `P / A` in PDF cells. Popovers retain actual lesson times and marks. No Lesson Times accordion or lesson-number explanation for this report.
- Class PDFs show all valid dates across landscape A4, with existing vertical continuation. Wide-table PDF headers use the same reduced padding as body cells so two-digit dates stay intact. Student/Teacher reports and Attendance Health calculations retain their existing projections.
- Settings uses equally stretched flex cards with Header/Content/Footer, top-right Calendar connection status, aligned actions and a vertical mobile stack. Existing handlers remain intact.

Direct consumers: Settings UI; application reports routes; V2 snapshot and PDF section generation; shared table (opt-in calendar presentation); optional current-roster name projection. Conditional integration assessment: no QR timing/recording, Zoom, Google Calendar provider, Class Model V2, schema, migration or permission changes. Historical attendance and roster snapshots remain authoritative; exact Replacement fulfilment and independent Extra records are preserved.

QA families: RPT-01–06, HIS-02, CAL-01, AUTH-03. These IDs are acceptance planning references, not claims of real staging PASS.

## Local validation

- Focused: `node --test tests/report-pdf-renderer.test.mjs tests/reports-v2-runtime.test.mjs tests/class-student-list-month-runtime.test.mjs`.
- Full suite: `npm test` (includes a production build).
- Separate build: `npm run build`.
- Lint: `npm run lint`.
- Browser: `node scripts/verify-reports-v2-browser.mjs` runs the actual Home/Reports components with authenticated synthetic SQLite handlers. Calendar/QR settings transport is mocked locally; no real provider calls.
- PDF inspection: `node scripts/inspect-reports-v2-pdfs.mjs` parses every generated page, checks margins/page numbers/intact two-digit date headers, and rasterizes first/continuation/final pages independently of screen CSS.
- `git diff --check` and conflict-marker scan.

Final local results (2026-10-20): focused report/legacy-roster/PDF tests PASS; full `npm test` **2,096/2,096 PASS**, 0 failures/skips (323.45s, includes production build); separate production build PASS; lint PASS (0 errors, 2 existing warnings); 12 role/report/Settings browser checks PASS, 0 browser errors and 0 provider calls; all 314 pages across 7 PDFs PASS margin/page-number checks, with intact two-digit calendar headers and all 3,266 marks preserved in each role's Class Attendance export; diff and conflict-marker scans PASS. Representative screen/PDF images were visually inspected. Real staging/provider validation remains NOT RUN. Synthetic browser/PDF summaries are retained beside this file; local generated screenshots and PDFs are under `work/reports-v2-evidence/` (not committed). The PDF stress fixture deliberately puts 23 lessons on one date to detect lost records and exercise long-row pagination; its unusually tall rows do not represent a typical Class timetable.

Environment notes: installed locked dependencies with `npm run install:ci`; extracted Debian's sqlite3 CLI under `/workspace/test-tools` for existing migration tests. Local browser/server checks and full tests need loopback access outside the restricted execution sandbox. No environment work changed repository dependencies or lockfiles. Initial missing-tool/sandbox attempts are not counted as PASS. The first full run found legacy roster fixtures without a preferred-name column; selecting that field only for the opt-in V2 caller fixes compatibility.

## Staging handoff — NOT RUN

No merge, deployment, live migration, attendance write or real Zoom/Google Calendar operation was performed. Review PR and CI first. After separately authorized staging deployment, bind the deployed SHA and record role/time/steps/observed vs expected evidence:

1. Main Admin: run all five reports; Teacher: run four permitted reports and confirm direct Teacher Attendance requests remain forbidden. Verify the existing Sidebar, active Reports state, navigation, Back, filters, retry and mobile menu.
2. Student List: all/specific/empty authorized Classes, homonyms with distinct IDs, English-only and bilingual names; no Search Student/current-roster explanation; overall and per-Class PDFs.
3. Class Attendance: February leap/non-leap and 30/31-day months, actual Replacement dates, cross-month fulfilment, Extra, multiple lessons on a date (including P and A), future/open/unrecorded blanks, withdrawn historical identities; compare screen and PDF to finalized source records.
4. Student/Teacher Attendance and Attendance Health: unchanged calculations, filters and existing export availability.
5. Teacher Settings: connected/disconnected/reconnect and Enter Teacher View states, equal card heights/footer alignment, mobile stack; QR Save, auto-sync and Disconnect through the existing authorized endpoints. Actual provider checks remain a separate staging gate.
