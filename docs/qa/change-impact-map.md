# BrightPath Change Impact and Regression Map

Version: 2026-10-17 draft. Source baseline: `3ad1df683e9bc0c527a8edaf81e7e05bdabc3fd7`. This is a **planning map**, not a live dependency scanner and not real Staging PASS.

Canonical project brain:
- [Approved requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8)
- [Decisions and superseded rules](https://app.notion.com/p/3ea8e92e6ba781148dacd4bd238877ba)
- [QA evidence and known bugs](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25)
- [16-module QA coverage map](https://app.notion.com/p/3fc8e92e6ba781779fe0e0235e19e00d)

**Before implementation:** identify actual changed files, call graph, data tables and conditional integrations against HEAD. Select the applicable tests below, add missing behavior-based regression tests, and report what is out of scope. A test ID here is a manual/acceptance QA identifier, not necessarily an automated test filename. Do not mark it PASS without dated evidence on the deployed SHA.

## Flow dependencies and test families

| Trigger or module | Direct checks | Conditional downstream and provider checks | QA families |
| --- | --- | --- | --- |
| Teacher invitation, resend, activation | teacher identity, pending/active login, email attempt, activation token | actual Resend provider and Teacher inbox, role projection | INV, AUTH, TCH |
| Login, logout, recovery, Teacher View | auth session, account status, role checks | Teacher Dashboard, Settings, Reports permissions | AUTH, TCH, DASH, CAL |
| QR lifecycle: Soft Cancel / Restore, Deactivate / Activate, Reset QR (`deactivate_qr`, `activate_qr`, `reset_qr`) | credential row + `qr_revision`, check-in guards, Start/Download QR, permissions, Attendance retained; see `docs/qa/qr-workflow/README.md` | Zoom Cancel/Restore (V3), recurring Extra, Replacement identity (out of scope), History, peer refresh; no provider or Calendar write | QR-01, LES, ZM, HIS, RF |
| Dashboard lesson actions | exact lesson, time/state, session identity | Class Detail, QR/Manual, History, peer UI | DASH, QR, HIS, RF |
| Teacher edit/archive/restore | teacher identity, assignments, authorization | lessons, Zoom, Attendance History, Calendar permissions | TCH, CLS, AUTH, HIS |
| Student enrolment or bulk removal | stable student identity, active enrolment, receipt | Class roster, QR, Reports, Recovery, historical records | STU, CLS, QR, RPT, REC |
| Create/Edit Class and Weekly Slots | Class Model V2, slot identity, future recurrence, teacher/platform | Zoom and Calendar if applicable, Timetable, Attendance, Reports, UI refresh | CLS, LES, TIM, RF, CAL, ZM, HIS, RPT, QR |
| Regular / Replacement / Extra / Substitute | exact occurrence lifecycle, source linkage, assigned teacher | Zoom provider resource, Google event, Attendance, Timetable | LES, ZM, CAL, QR, TIM, HIS |
| Zoom weekly meeting (`lib/zoom-weekly-rule.mjs` on the page and the server, `seriesDates`/`planSharedMeeting` in `lib/zoom-shared-meeting.mjs`, `lib/zoom-class-sync.ts`) | Owner rule 2026-12-25: weekly rows on one Zoom account share one meeting; weekdays, times, Start Dates and End Dates may differ. The series runs at one row's time; lessons at another time are moved one by one (five at save, the rest by the worker), again after every series change. Zoom gets every lesson at once, at most 50, counted over all rows on the account; an End Date past the 50th is refused, an empty one is filled with it on the page, and a chosen earlier one stays until the Start Date of that row changes: a new Start Date always sets a new automatic End Date (`changeStartDate`). A date on which a row has not started or has ended stays on Zoom without a BrightPath lesson. A meeting saved earlier with only one part of its lessons gets the rest once (`advanceSharedPeriods`, worker every minute, retry after 15 min); nothing is extended at night otherwise. Same Meeting ID, never a new meeting. Regular series first, then cancelled and booked-Replacement days removed again; Type 2/3 meeting becomes Type 8 only on an edited save. Each date keeps the time BrightPath last set on Zoom (`moved`); a date someone else moved is left alone. A weekly Import is scheduled from its rows on the same meeting; a one-time Import is only renamed | Class Detail Zoom status, Zoom Schedule occurrences, End Date autofill in Edit Class, Extra loans and booked Replacements (kept, see the next row), Cancel, Timetable and Attendance end at the End Date, Google Calendar not touched | ZM, CLS, LES, TIM, RF |
| Extra and Replacement during a weekly schedule change (`lib/zoom-kept-lessons.ts`, used by `edit_class` before Save and by `reconcileSharedMeeting`) | An Extra borrows the last lesson of the Class over all its weekly rows (`lib/zoom-extra-source.ts`) and follows it when an End Date or a row changes; the lesson it held becomes a plain weekly lesson or is retired. Owner rule 2026-12-25: the weekly series is changed first, then each on-loan Extra and same-account Replacement is moved back to its own date and time on the same meeting, and Zoom is read back. The Extra later returns its day at the new weekly time; cancelling a Replacement restores its original at the new weekly time. The original of a Replacement outside Zoom stays on Zoom and gets the new time too. Refused before Save, naming the lesson: the borrowed or replaced day is removed, the new time starts before the Extra ends or equals the kept lesson, the lesson is in progress, its Zoom move is unfinished or under review, the Extra uses a finished lesson's occurrence, or a Replacement request is waiting. Changes to rows on another Zoom account are not stopped. A failed move is reported and Retry continues | Loan receipt, occurrence claim and V3 pointers, original lesson time, automatic Extra return, Replacement Cancel, worker moves on the same day, Class Detail error; Attendance, notes and Google Calendar not written | ZM, CLS, LES, TIM, RF |
| Saved Zoom occurrence ID of a lesson (`locateZoomOccurrence` in `lib/zoom-occurrence-v3.mjs`; Cancel, Restore, Replacement, lesson Edit, non-Zoom Replacement, Extra loan) | Zoom gives lessons new IDs when the weekly series changes. When the saved ID is gone, the only lesson at the exact date, time and length on the same meeting is used and its ID saved. The time comes from the lesson row, which Edit Class updates, not from the saved record. None, several, or a saved ID that Zoom still lists elsewhere: blocked | Zoom provider resource, Attendance, Calendar | LES, ZM-01, ZM-05, ZM-06, RF |
| Zoom Import / booking / approvals / restore | account + meeting ID, slots, provider lifecycle, idempotency | imported siblings, Class Detail, Timetable, Calendar, Attendance | ZM, CLS, LES, RF |
| Import reads mixed schedules (`readWeeklyRows` in `lib/zoom-import.mjs`) | Owner request 2026-12-26: one meeting whose lessons differ in time, length or dates is read as several Weekly Schedule rows from its occurrences. A single lesson moved on Zoom (Extra or Replacement; Zoom does not say which) is listed on the card and in Create Class, not made into a row. A row that ended in BrightPath while its weekday stays on Zoom cannot be told apart. Invalid durations and a series without a lesson on its own weekday stay refused | Create Class rows, zoom sync after save (a series PATCH may remove a listed lesson), class Restore check and Import mismatch state | ZM, CLS, LES |
| Weekly Schedule duplicate rule (`weeklySlotDuplicateError` in `lib/weekly-slot-duplicates.mjs`, used by Add Class, Import and Edit Class on the page and the server) | Same weekday, time and platform is a duplicate only when a date has both rows (inclusive; empty End Date runs on, and the error asks for an End Date instead of choosing one). Zoom rows apart in dates are allowed on any account: same account shares one meeting, another account has its own. Other platforms: same weekday and time stays a duplicate | Class save on all three entries, Zoom meeting sharing, Timetable, Attendance | CLS, ZM |
| Zoom account picker visibility (`hidden` in `lib/zoom-provider-accounts.mjs`; old Zoom Account 2 hidden, shown as "Zoom Account 2 (Old)"; `ZOOM_ACCOUNT_4` shown as "Zoom Account 2", listed between 1 and 3) | Edit Class Weekly Schedule, Zoom Schedule board tabs (old Account 2 tab always hidden), Add Schedule, Replacement and approval account pickers, Import from Zoom sections; old Account 2 never appears in a picker, including for records that already use it | server validation, provider credentials, `zoom_class_mappings` and history unchanged; labels in cards and emails now read "(Old)" | ZM, CLS, LES, RF |
| Zoom account logins (Settings; `lib/zoom-account-logins.ts`, `/api/zoom-account-logins`) | Main Admin saves Gmail + encrypted password per visible Zoom account and ticks Teachers; Teacher sees only ticked accounts; reveal re-checks ACTIVE + ticked on the server and writes `audit_logs`; Teacher permanent removal clears viewer rows; see `docs/zoom-account-logins.md` (ZL-01..ZL-08) | no Zoom API, Calendar, class mapping or Attendance write; needs `ZOOM_CREDENTIAL_ENCRYPTION_KEY` secret and migration 0041 on the target | ZM, AUTH, TCH |
| Zoom Migration Center (temporary, old Zoom Account 2 -> new, Issue #358) | Main Admin only, per-Class receipt and idempotency, verified create -> read-back -> mapping switch, old meeting untouched | Class Detail, Zoom Schedule join link, Timetable refresh; Bookings and REVIEW Classes stay on old account (see `docs/qa/zoom-migration-center.md`, MC-01..MC-08) | ZM, CLS, AUTH, RF |
| Start QR / manual check-in / finalize | valid lesson, OPEN/CLOSED session, QR token, eligible enrolments | History, Reports, Lesson Note, teacher live updates | QR, HIS, RPT, RF |
| Attendance corrections and History | session/student identity, permission, original QR provenance | reports PDF, counts, lessons closed state | HIS, QR, RPT |
| Reports / Class Student List | scope/period, active roster vs historical attendance, PDF and XLSX | Class/student identity, history filters, permission | RPT, HIS, STU |
| Calendar Settings / sync | per-teacher Google OAuth, calendar choice, sync flags; owner rule 2026-12-25: a failed sync is recorded but not shown on the Class, after a save or in Action Required, only after pressing Retry | actual provider event create/update/delete, teacher impersonation guard | CAL, CLS, LES |
| Archive / Restore / Recovery | source identity, exact snapshot, safe restore, no historical mutation | R2, Postgres metadata, external provider cleanup | REC, STU, TCH, CLS, ZM, CAL |
| UI refresh / cross-user state | origin and dependent views update without full-page refresh | Durable Object / multiple authenticated clients | RF, DASH, CLS, QR |
| Infrastructure / CI | Worker, Hyperdrive, Supabase, migration, test/build | Cloudflare deployment SHA, R2, staging runtime provider behavior | INF, REC |

## Edit Class default change assessment

Path: Edit Class → `class_weekly_slots` → eligible future `lesson_instances` → Class Detail / Timetable / Attendance / History / Reports. Depending on what changed: zoom slot provider mappings, Google Calendar events, dashboard projections, and peers.

Start with these **13 QA IDs** from the Notion catalog:
`CLS-02`, `CLS-03`, `CLS-04`, `CLS-05`, `LES-02`, `TIM-01`, `RF-01`, `RF-04`, `CAL-03`, `ZM-08`, `HIS-03`, `RPT-03`, `QR-01`.

- Confirm Start Date is authoritative and weekday is derived; editing/deleting/adding slots preserves stable slot IDs for unchanged slots.
- Confirm historical Attendance/Notes unchanged and existing active enrolment retained.
- Confirm same teacher permissions and assigned teacher/slot semantics.
- Confirm UI refreshes without global reload, including peer Teacher views where supported.
- Run provider tests **only when touched or at risk**; actual Zoom/Calendar effects need staging/provider-side validation.
- Make no claim that these 13 cases are already implemented as automatic tests or have passed staging.

## Per-change checklist

1. **Scope:** user flow, expected vs actual, originating page, API/DB and planned diff.
2. **Impact:** direct and conditional consumers, permission boundaries, provider effects, migration/backfill impact and protected historical data.
3. **Tests:** list QA IDs and exact automated tests found by searching the repository; do not invent test file paths.
4. **Verification:** focused tests, full `npm test`, `npm run build`, `git diff --check`, no conflict markers, PR review and CI.
5. **Staging:** compare deployed SHA, Teacher/Main Admin roles, exact reproduction, Zoom/Google provider IDs where applicable. Mark PASS/FAIL/BLOCKED/NOT RUN. Previous SHA evidence is STALE.
6. **Writeback:** record confirmed root cause, branch/commit/PR, tests, CI, real staging status, provider result, unresolved risks in Notion. If Notion inaccessible, declare pending and do not invent confirmation.

Status key: `NOT RUN` means not tested, `BLOCKED` means could not complete, `FAIL` means observed difference, `PASS` requires evidence, `STALE` is evidence on an older SHA.

Do not update this map by automatically copying undocumented behaviors into approved requirements. Review additions against Notion decisions and current source first.
