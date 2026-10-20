# Students table and parent phones — local evidence

Base: `950a1f3fbaa4fbcd5ec4bfbfea2fee3e4609bdc3` (successfully fetched origin/main). Branch: `feature/students-table-parent-phones`.

Live Current Requirements, Decision Log and QA Evidence pages were read before implementation. The user's Students redesign is the authority for this change. Impact cases: STU/REC; linked CLS/QR/HIS/RPT regression coverage. Provider behavior is unchanged.

## Implementation

- Students and Archived Students use a compact, horizontally scrollable table. Shared lists elsewhere retain their existing card layout. Stable-ID selection, 25-row pagination, existing bulk execution/retry, permissions and archive/remove actions are reused.
- A single Search Student input matches partial English name, Chinese/preferred name or school, including archived results. No filter/sort dropdowns.
- Compact two-column Add/Edit forms collapse on mobile. Only English Full Name is required. Parent phones appear in View, never in the table.
- Separate nullable `father_phone` and `mother_phone` fields. Legacy guardian name/contact remain untouched and visible as Legacy Guardian Contact. No identity inference/backfill. Omitted contact fields retain exact stored values atomically, including edits from older clients; explicit empty parent values clear that parent only.
- Edit returns the committed student row; table and View update immediately without waiting for a reconciliation GET.
- Explicit bulk-recovery and system-backup column lists include parent fields; old recovery snapshots remain restorable with null parent fields. No changes to Attendance, Reports, Zoom or Calendar calculations/provider behavior.

## Migrations and compatibility

SQLite `0023_student_parent_phones.sql` and Postgres `0028_student_parent_phones.sql` only add two nullable text columns. Existing guardians are neither dropped nor renamed. Both journals updated. Tested against real SQLite and PGlite schema fixtures, including pre-migration rows. No database or staging migration was applied.

Before any separately approved deployment, apply the appropriate reviewed migration through the established migration workflow. Existing deployed clients can omit parent fields without erasing them. Existing shared-student authorization remains server-enforced; this task does not change account/class access policy.

## Verification

- Focused tests: 46/46 PASS (new migration/API/legacy compatibility/recovery/search/table tests plus existing list, usability, migration and roundtrip checks).
- Chromium actual application + authenticated local API/SQLite: Main Admin and Teacher PASS. Tested 31-row pagination/cross-page selection, English/Chinese/school search, Add/Edit/View, only-English-required validation, legacy isolation, 390px mobile overflow, and immediate saved table/View while subsequent GET is deliberately unavailable. `checks.json`; screenshots are synthetic local data. Provider calls: zero. No browser errors.
- Production build PASS.
- Lint PASS with two pre-existing warnings (`editAttendance`, `selectedMeetings`).
- Supplemental TypeScript check: 38 pre-existing diagnostics on both exact base and branch, zero new; see `typecheck-baseline.json`. Typecheck is not green.
- Initial full test run exposed two obsolete source assertions for the old 11-column INSERT and direct guardian assignment. Those assertions were updated for the new 13-column INSERT/omission-preserving UPDATE and pass in the focused rerun.

## Staging handoff — NOT RUN

After Draft PR review and CI, obtain approval for migration/deployment. Record deployed SHA and test actual Main Admin/Teacher Add/Edit/View and old guardian records, both parent numbers, legacy client omission, selection/pagination/search, archive/restore, permanent-removal/recovery and linked Class/QR/Attendance History/Reports data. Confirm migration compatibility and zero provider changes. Local tests/build do not establish deployed QA. No merge or deployment authorized/performed.

Final full `npm test`: **2096/2096 PASS**, zero failures/skips (473.94s test phase). Standalone `npm run build`: PASS. Final lint: zero errors/two existing warnings. `git diff --check`, staged diff check and conflict-marker scan: PASS.
