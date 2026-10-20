# Attendance Health — Reports V2

## Scope and verified base

- Approved request: new Attendance Health report for Main Admin and Teacher, using the Reports V2 Home → configuration modal → Results flow.
- Successfully fetched `origin/main` before coding. Base: `37af9cc71bdb8ce5f574e207355425773c57713b` (includes Reports V2 and the Class Detail grace-window repair).
- Independent feature branch: `feature/attendance-health`; previous work left intact.
- Relevant live Notion Current Requirements, Decision Log and QA Evidence reviewed. Notion described health indicators as a future candidate; the user's explicit approved request supplies the new scope/thresholds.
- Impact: read-only Reports V2 calculation/display/configuration; report export route rejects Health. QA map: RPT-01–06, HIS-02/03, LES-02/03. No database migrations, data mutations, provider calls, Student Portal or Class Detail changes.

## Calculation and UI contract

Reuses the existing Reports V2 authorized Class scope, current/historical student identity projection, MYT month window, completed-session eligibility, exact Regular–Replacement fulfilment, attendance mark normalization and existing `buildStudentAttendanceSummary`. The existing four reports keep their data shapes, controls and PDF behavior. Attendance History, Class Model V2, Zoom and Calendar are unchanged.

- Rank one row per Student ID **and Class ID**; never merge homonyms.
- Present / Total uses all reliable P/A records from the selected month, not a fixed ten-lesson window. Future, cancelled/replaced and unfinalized occurrences do not contribute. Unknown/Pending marks never become manufactured absences. Legacy Late/Leave follow established report normalization.
- Completed Replacement fulfils its exact linked Regular once, retaining actual Replacement date/time. Extra and distinct weekly-slot occurrences remain independent. No date/name-based merging or historical writes.
- Healthy ≥80%, Watch ≥60% and <80%, At Risk <60%, using the actual ratio before display rounding. No eligible P/A records → null percentage / Insufficient Data, never fake 0% or Healthy.
- Donut counts each distinct Student ID once, using summed eligible Present and Total across authorized selected Classes (not an unweighted mean of Class percentages). Insufficient students are explicitly excluded from the three-sector chart.
- Health filter applies to each view's classification: ranking rows use per-Class health; chart uses combined health. A student's Class may be At Risk while their combined attendance is Watch, so filtered ranking/chart counts need not match. Both scopes are explained on the Results page.
- Lowest First is default, Highest First and Most Consecutive Absences are available. Insufficient rows sort last. Ties use stable names/IDs. Absence ranking uses the **longest consecutive run of eligible recorded absences within this month**, resetting at Present; warnings appear for runs of at least two. It is not a claim of current/trailing absence or a prediction.
- Student row expands to actual monthly P/A dates/times/types. Existing dialog/labels/focus, retained filters and Results loading/empty/error/retry are reused.
- One donut, no By Class tab, no overall summary cards, no PDF controls. The PDF API explicitly rejects Health, including direct requests.

## Local evidence

Synthetic fixtures only; no live school data or provider access. [Health browser checks](evidence/checks.json) and [existing Reports browser checks](evidence/other-reports-checks.json) use actual components, authenticated session handlers and SQLite. Health checks exercise 23 completed lessons per Class, all health levels, Insufficient Data, name/ID identity, Class/status intersection, chart deduplication, three sorts, expandable records, modal/Back persistence, empty states, no export/tabs/summary cards and 390px mobile overflow. Existing four report/PDF flows pass unchanged.

Focused regression suite covers exact thresholds including rounding boundaries, all-month calculation, weighted combined distinct-student distribution, homonyms/multi-Class identities, Class/health filtering, insufficient/unknown/Pending/open/future/cancelled data, Late/Leave normalization, chronological streaks, all ranking orders, exact and cross-month Replacement, independent Extra/weekly slots, duplicate input records and historical non-roster identities. Real SQLite and PGlite/Postgres route tests verify Main Admin/owner/team access, outsider/temporary participation rejection, no PDF, unchanged attendance records and zero provider calls.

Reproduce:

```sh
node --test tests/attendance-health.test.mjs tests/reports-v2-runtime.test.mjs tests/report-date-filter-runtime.test.mjs
node scripts/verify-attendance-health-browser.mjs
QA_OUTPUT_DIR=/tmp/reports-v2-health-compat node scripts/verify-reports-v2-browser.mjs
```

Browser prerequisites: installed project dependencies and Chromium (`/usr/bin/chromium`). Default Health evidence output: `work/attendance-health-evidence`, overridable via `QA_OUTPUT_DIR`.

## Validation

- Focused tests: **25/25 PASS**.
- Actual Chromium Main Admin/Teacher Health and existing Reports V2 browser flows: **PASS**. Desktop/mobile screenshots visually inspected.
- Lint: **0 errors**, two existing warnings (`editAttendance`, `selectedMeetings`).
- Additional standalone TypeScript: baseline failure, **38 diagnostics on both the exact main archive and feature**, identical by file/code/message. Zero new errors. The two Class Detail timer diagnostics were already in this task's verified main. See [comparison](evidence/typecheck-comparison.json).
- Full `npm test` (production build + repository suite): **2,090/2,090 PASS**, zero failures/skips; test phase 481.28 seconds.
- Separate final `npm run build`: **PASS**, production Worker/client assets generated.
- `git diff --check` and conflict-marker scan: **PASS**.

[Complete changed-file manifest](files-changed.txt).

## Staging — NOT RUN

No merge, deployment, migration or provider write is authorized/performed. Local PASS and CI do not establish real staging QA.

After Draft PR review/CI and explicitly approved staging deployment, test real Main Admin and Teacher/effective Teacher View accounts:

1. Home card → modal (MYT month, All/specific authorized Class, all health filters) → Run → Results → Back with retained values; keyboard and mobile behavior.
2. Reconcile Present/Total and P/A expansion with finalized monthly Attendance History, including >10 lessons, multiple weekly slots, historical students, homonyms and multiple enrolments. Confirm no writes.
3. Verify exact Regular/Replacement fulfilment once (including across months), actual date/time, independent Extra and excluded future/cancelled/unfinalized records.
4. Check raw 80%/60% thresholds, Insufficient Data and zero-data neutral chart. Confirm chart counts distinct students using combined eligible attendance while ranking remains per Class; validate separate health-filter classification scopes.
5. Check longest monthly recorded absence runs, Present reset, all ranking orders, stable ties and Insufficient rows last.
6. Teachers cannot request foreign Class/Student data; temporary lesson participation grants no whole-Class report scope. Health PDF requests fail; old reports and their PDFs still work.
7. Confirm Student Portal, Class Detail, Attendance History and existing Zoom/Calendar lifecycle remain unchanged. No new provider integration requires live provider writes for this report.

Next gate: Draft PR review → CI → approved staging deployment → real-role QA → user approval → release.
