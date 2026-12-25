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
| Shared Zoom meeting periods (`currentPeriod`/`periodDue` in `lib/zoom-shared-meeting.mjs`, `advanceSharedPeriods` in `lib/zoom-class-sync.ts`, worker every minute) | Zoom holds one period at a time (same weekdays, at most 50 dates); after its last date the worker moves the same Meeting ID on to the next period; Regular series first, then cancelled and booked-Replacement days removed again; Type 2/3 meeting becomes Type 8 only on an edited save; retry after 15 min; no new meeting. Applies to one-row Classes too: a new meeting is created with its first period only (`newMeetingPeriod`), and a Zoom row's End Date change is a Zoom change. Each date keeps the time BrightPath last set on Zoom (`moved`), so removing or shortening an earlier row that day moves the date back to its own slot's time and length; a date someone else moved is left alone. A weekly Import is scheduled from its rows on the same meeting (rows may differ from Zoom); a one-time Import is only renamed | Class Detail Zoom status, Zoom Schedule occurrences, Extra loans (block a switch while on loan), Replacement source cleanup of a lesson not yet on Zoom (already absent), Cancel, Google Calendar not touched | ZM, CLS, LES, RF |
| Zoom Import / booking / approvals / restore | account + meeting ID, slots, provider lifecycle, idempotency | imported siblings, Class Detail, Timetable, Calendar, Attendance | ZM, CLS, LES, RF |
| Weekly Schedule duplicate rule (`weeklySlotDuplicateError` in `lib/weekly-slot-duplicates.mjs`, used by Add Class, Import and Edit Class on the page and the server) | Same weekday, time and platform is a duplicate only when a date has both rows (inclusive; empty End Date runs on, and the error asks for an End Date instead of choosing one). Zoom rows apart in dates are allowed on any account: same account shares one meeting, another account has its own. Other platforms: same weekday and time stays a duplicate | Class save on all three entries, Zoom meeting sharing, Timetable, Attendance | CLS, ZM |
| Zoom account picker visibility (`hidden` in `lib/zoom-provider-accounts.mjs`; old Zoom Account 2 hidden, shown as "Zoom Account 2 (Old)"; `ZOOM_ACCOUNT_4` shown as "Zoom Account 2", listed between 1 and 3) | Edit Class Weekly Schedule, Zoom Schedule board tabs (old Account 2 tab always hidden), Add Schedule, Replacement and approval account pickers, Import from Zoom sections; old Account 2 never appears in a picker, including for records that already use it | server validation, provider credentials, `zoom_class_mappings` and history unchanged; labels in cards and emails now read "(Old)" | ZM, CLS, LES, RF |
| Zoom account logins (Settings; `lib/zoom-account-logins.ts`, `/api/zoom-account-logins`) | Main Admin saves Gmail + encrypted password per visible Zoom account and ticks Teachers; Teacher sees only ticked accounts; reveal re-checks ACTIVE + ticked on the server and writes `audit_logs`; Teacher permanent removal clears viewer rows; see `docs/zoom-account-logins.md` (ZL-01..ZL-08) | no Zoom API, Calendar, class mapping or Attendance write; needs `ZOOM_CREDENTIAL_ENCRYPTION_KEY` secret and migration 0041 on the target | ZM, AUTH, TCH |
| Zoom Migration Center (temporary, old Zoom Account 2 -> new, Issue #358) | Main Admin only, per-Class receipt and idempotency, verified create -> read-back -> mapping switch, old meeting untouched | Class Detail, Zoom Schedule join link, Timetable refresh; Bookings and REVIEW Classes stay on old account (see `docs/qa/zoom-migration-center.md`, MC-01..MC-08) | ZM, CLS, AUTH, RF |
| Start QR / manual check-in / finalize | valid lesson, OPEN/CLOSED session, QR token, eligible enrolments | History, Reports, Lesson Note, teacher live updates | QR, HIS, RPT, RF |
| Attendance corrections and History | session/student identity, permission, original QR provenance | reports PDF, counts, lessons closed state | HIS, QR, RPT |
| Reports / Class Student List | scope/period, active roster vs historical attendance, PDF and XLSX | Class/student identity, history filters, permission | RPT, HIS, STU |
| Calendar Settings / sync | per-teacher Google OAuth, calendar choice, sync flags | actual provider event create/update/delete, teacher impersonation guard | CAL, CLS, LES |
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
