# QR and PDF stabilization

Baseline: latest `origin/main` fetched at `1f56146472ba36ab5873bf5a754a9f2fd09316cb`.
Branch: `repair/qr-and-pdf-stabilization`. Live Notion Current Requirements,
Decision Log, QA Evidence and Change Impact pages were consulted on 22 October
2026. The user's additional Student PDF requirement supersedes the earlier
lesson-number PDF presentation, without changing the interactive report.

## Confirmed QR root cause and release dependency

The supplied Teacher HAR has GET 10, three POST 0 failures (500), successful
POST 5/10/15 and subsequent GET 15. Raw HAR/session material is not committed.
The endpoint already accepts numeric zero, authorizes the signed-in active
Teacher and binds zero directly; the PostgreSQL adapter also preserves zero.

Read-only inspection of **brightpath-staging**, project
`xuudylagbzxigkovxdpd`, confirmed:

- `teachers_qr_expiry_minutes_check` is still
  `CHECK ((qr_expiry_minutes = ANY (ARRAY[5, 10, 15, 20, 30])))`.
- Column default remains `15`.
- The migration journal does **not** contain SHA-256
  `24b7796dc95038917bbc9e134a8d65d0c198079259cd3fd0962069fb4e51c04f`
  for existing `drizzle-postgres/0029_qr_no_limit.sql`.

Thus staging code was deployed ahead of the required existing schema migration.
This is not a falsy-zero validation or Teacher permission defect. The real-route
PostgreSQL regression reinstates that exact old constraint, reproduces rejection
of zero three times while timed values work, then applies the existing reviewed
migration **only in isolated PGlite** and verifies zero persists. Production
adapter preserves PostgreSQL check-violation code/constraint fields.

The small source change returns an explicit schema-not-ready 503 instead of an
opaque 500 for this exact constraint. It never acknowledges an unsaved policy,
substitutes timed minutes, performs runtime DDL or changes QR security/deadlines.
**Successful staging No Limit persistence remains BLOCKED until the existing
0029 migration is separately approved/applied through the release process.**
No new schema or migration is included, and no remote database write was made.

## PDF changes and protected scope

- Both timetable roles already use `exportTimetablePdf`. It now prints only
  BrightPath Tuition Centre and Weekly Timetable above the captured full grid.
  Teacher/Platform, week range, dates list and printed pagination are removed;
  grid starts at 24mm instead of 43mm. A4 landscape, filters, card rendering,
  colors and complete Monday–Sunday content/pagination remain shared.
- Class PDF uses one compact Class | Regular schedules | Month heading. Every
  existing authorized Regular schedule is included; long headings wrap to fit.
- Student PDF uses its existing calendar projection: Student | Month, then
  Class Name and calendar days, one row per Class. No lesson-number or Lesson
  Times table remains in this PDF. Interactive lesson matrices are unchanged.
- Class/Student PDFs share centered calendar headers/cells and one concise
  legend. Multiple marks are explicit chronological lines, never a wrapped
  slash expression. Oversized rows retain the Student/Class label on continuation
  pages. The header band meets the row grid without an extra gap.
- Existing calendar length, P/A/blank and Late/Leave compatibility normalization
  are preserved. No attendance, enrolment, historical session, slot ID, report
  query/filter, authorization or other report type is changed.
- Zoom/Google/provider behavior and writes are outside this repair. Manual QA
  families: QR-01, TIM-01, RPT-03, HIS-03; also role authorization and stable
  Class Model V2 identity checks. Local tests do not constitute staging PASS.

## Reproducible synthetic visual evidence

Run `node scripts/verify-pdf-stabilization.mjs` with installed dependencies,
`/usr/bin/chromium` and `pdftoppm`. Default output is
`/tmp/brightpath-pdf-stabilization`; `QA_OUTPUT_DIR` overrides it.
All calls/data are local/synthetic. No real user login, staging or provider call.

The samples in [samples](samples) include Main Admin and Teacher timetable,
Class Attendance and Student Attendance PDFs. Timetables contain 14 cards over
Monday–Sunday, overlapping lanes, Regular/Replacement/Extra and Cancelled states.
Class samples have 45 students (including distinct same-name identities), two
Regular schedules, four same-day lessons and pagination; Student samples have
three identities across two Classes with a Chinese Class name. All legitimate
marks, including repeated identical marks and blank dates, remain visible.

Visual review covered both roles, all timetable pages, attendance first and
continuation pages, compact headings, complete day columns and margins.
Automated PDF.js assertions additionally count every mark across pages and
verify day-column/student-row containment, intact two-digit day headers, long
multi-slot wrapping and 70-mark oversized-row continuation without lost identity.

## Validation and delivery

[Draft PR #289](https://github.com/longshao200/brightpath-attendance/pull/289)
contains the current validation and CI status. Review and CI precede any
separately approved migration/deployment. Real deployed-role QR refresh/re-login,
5/10/15 and No Limit checks, active countdown/security boundaries and real
Main Admin/Teacher PDF exports are NOT RUN in staging. No merge or deployment.

### Changed files

Application code:

- `app/api/qr-settings/route.ts`
- `app/api/reports/pdf/route.ts`
- `lib/report-pdf-renderer.mjs`
- `lib/reports-v2-model.ts`
- `lib/timetable-pdf-export.ts`

Regression and visual tooling:

- `tests/qr-settings-stabilization.test.mjs`
- `tests/pdf-stabilization.test.mjs`
- `tests/reports-v2-runtime.test.mjs`
- `tests/reports-readability.test.mjs`
- `tests/support/pdf-stabilization-fixture.mjs`
- `tests/support/timetable-repair-fixture.tsx`
- `scripts/verify-pdf-stabilization.mjs`

Evidence: this README, the six PDFs in `samples/` and that directory's
`.gitattributes` (PDFs are binary artifacts; their xref trailing spaces must not
be edited as source whitespace).

### Local results

- Final focused data regressions: 31/31 PASS.
- Final PDF/timetable rendering regressions: 24/24 PASS.
- Separate final production build: PASS.
- Final lint: zero errors; two existing unused-variable warnings in
  `app/page.tsx` and `components/zoom-import.tsx`.
- Synthetic visual generation/review for Main Admin and Teacher: PASS for
  timetable (both pages), Class and Student calendars, including Class
  continuation/final pages. This does not establish real staging QA.
- Final full-suite result: recorded in the PR handoff.
- PR-range whitespace and tracked conflict-marker scans: PASS.

The first local suite attempt exposed a missing `sqlite3` executable and a stale
Student PDF assertion. SQLite CLI 3.46.1 was prepared under `/tmp` for validation;
no system or repository dependency change was needed. The old assertion now
checks the user-requested Student calendar. No unrelated test is suppressed.

Main advanced to `1af11949e2b74b1bf761ea34a82da4d8df517d2e` during this task;
PR #289 is mergeable against that base. Its separate approval latency changes
are not included in this repair; its adapter timing wrapper preserves the
PostgreSQL constraint error used by the QR diagnostic.
