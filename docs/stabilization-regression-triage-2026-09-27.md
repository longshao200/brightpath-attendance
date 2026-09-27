# Stabilization and regression triage — 2026-09-27

## Baseline result

The full source test run under the available Node.js 20.20.2 runtime completed with 284 tests: 279 passed and 5 failed. The five failures reduce to three environment root causes; no product assertion failed.

| Failure | Root cause | Classification | Resolution/status |
| --- | --- | --- | --- |
| `cross-midnight-lesson-time`, `live-attendance-timezone-sync`, and `pilot-ux-consolidation` cannot import `.ts` files | Direct TypeScript module loading is unavailable in Node 20 | D / duplicate environment failures | Run on the declared Node >=22.13 runtime |
| `manage-students-roster-flow` cannot import `node:sqlite` | `node:sqlite` is unavailable in Node 20 | C + D | Run on Node 22; no database or application change required |
| `ui-components` cannot read `dist` | The direct test command does not build the application first, and the Node 20 runtime cannot run the Vinext build | D / duplicate build prerequisite | Build with Node 22 before the UI catalog test |
| Teacher Schedule Board fails standalone typecheck at two conditional links | `unknown` API-row values were used directly as React conditions | A + E | Coerce the two optional URL values to booleans before rendering |

The previously reported Current Students source assertion is not failing on this baseline. Its coverage now targets the owning `ClassStudentsDialog` component, while the compact preview and complete-list behavior remain separately covered.

## Verified regression areas

Focused source, model, and contract suites passed for Teacher and Main Admin login surfaces, Enter Teacher View, Teacher Dashboard and Schedule Board, Current Students and Class Detail, Substitute Teacher operations, Attendance, Timetable and PDF export, Deleted Data recovery, System Recovery, staging bootstrap safeguards, and Calendar lifecycle behavior.

These checks are automated contract/model coverage, not a claim of an authenticated browser smoke test against staging. No deployment or production operation was performed.

## Required PostgreSQL migrations

Current staging application code requires all three migrations, in order, if they are not already recorded as applied:

1. `0007_lifecycle_recovery.sql` — creates `recovery_snapshots`, which permanent Class/Student deletion and Deleted Data recovery read and write.
2. `0008_lesson_substitute_teacher.sql` — adds `lesson_instances.substitute_teacher_id`, `substitute_reason`, the Teacher foreign key, and lookup index used by timetable, attendance authorization, and substitute operations.
3. `0009_system_recovery.sql` — creates System Recovery point, backup-job, restore-job, and audit tables used by the Recovery Center API and scheduled backup worker.

Do not replay the full migration chain. Inspect the staging migration journal and apply only unapplied migrations through the normal staging migration workflow. No migration was applied during this triage.

## Environment boundary

The repository declares Node.js `>=22.13.0`. The container provides Node.js 20.20.2, and downloading Node 22 is blocked by registry policy (`403 Forbidden`). Standalone typecheck also depends on generated Cloudflare ambient declarations and includes unrelated example adapter errors. The two application type regressions found in the Schedule Board were fixed; the remaining environment/configuration errors are reported separately rather than being “fixed” by changing working application behavior.
