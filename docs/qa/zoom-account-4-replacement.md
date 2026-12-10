# Zoom Account 2 replacement (internal ZOOM_ACCOUNT_4)

Requirement: Notion Decision Log, "2026-11-30 User-confirmed Zoom Account 2 replacement requirement" and "2026-11-30 Zoom Account 4 Cloudflare Staging Secrets verified by name". Reuses the approved cross-account migration ("2026-11-30 Approved: migrate a Class between Zoom provider accounts by creating a new meeting", PR #355) and its stale-receipt recovery (PR #356).
Baseline main: `c6d6ec4c41999e56a3c9d58358441ac435bbad3a`.

Status: source implemented with automated regression tests. Database migrations NOT APPLIED to staging. Staging deployment, OAuth check of the new account and real Zoom provider QA are NOT RUN.

## What changed

- New provider key `ZOOM_ACCOUNT_4`, shown as "Zoom Account 2" (short Platform label "Zoom 2"), listed between Accounts 1 and 3. It reads only `ZOOM_ACCOUNT_4_ACCOUNT_ID`, `ZOOM_ACCOUNT_4_CLIENT_ID` and `ZOOM_ACCOUNT_4_CLIENT_SECRET`. It never falls back to the old `ZOOM_ACCOUNT_2_*` bindings, and the old key never reads the new ones.
- The old `ZOOM_ACCOUNT_2` stays a valid, separate identity with its label "Zoom Account 2" and its credentials. Nothing disables it, rewrites its rows or deletes its meetings.
- Account 4 gets the host-identity checks Account 3 already had: import, join link, occurrence cancel, Replacement cancel, one-off delete and restored-meeting cancel compare the saved host as well as the meeting ID before acting (`zoomAccountRequiresHostIdentity`).
- Every selector built from the provider registry now lists the new account: Edit Class Weekly Schedule account, Zoom Schedule board and Add Schedule, approval account, Import from Zoom sections, booking emails.
- `wrangler.staging.jsonc` declares the three Account 4 secret names as required (names only; no values, no Cloudflare change). The Worker cron for approved Extras also runs when only Account 4 is configured.

## Database migrations and ordering

| Chain | File | Journal idx | After |
| --- | --- | --- | --- |
| SQLite (D1) | `drizzle/0033_zoom_account_4.sql` | 29 | `0032_lesson_platform_override` |
| PostgreSQL | `drizzle-postgres/0039_zoom_account_4.sql` | 34 | `0038_lesson_platform_override` |

Both widen the `provider_account_key` CHECK on `zoom_class_mappings` and `zoom_booking_requests` to include `ZOOM_ACCOUNT_4`. PostgreSQL swaps the two constraints in place. SQLite has to rebuild both tables; the rebuild copies every row unchanged, keeps all indexes and foreign keys, keeps the `original_platform_type` column that 0032 added and recreates its two triggers (a DROP TABLE would otherwise drop them). Neither file contains an UPDATE or DELETE. `scripts/test-bootstrap-manifest.json` has the new artifact hash and the new schema digest, computed with the offline PGlite bootstrap.

Apply order on staging: PostgreSQL 0039 must be applied before a build with this change serves traffic, or saving a Weekly Schedule on Account 4 fails the CHECK. Applying 0039 earlier is harmless for the current build.

## Migrating Classes from old Account 2

1. Inventory first (read-only). Run the manual workflow "Inventory staging Zoom account migration" (main only, `environment: staging`). It runs `scripts/inventory-staging-zoom-account-migration.mjs` inside `BEGIN TRANSACTION READ ONLY` and always rolls back. It makes no Zoom call and prints no host ID or credential. Output per old Account 2 meeting:
   - `MIGRATE`: ACTIVE Class, one LINKED Weekly Schedule meeting, host present, no open migration.
   - `IN_PROGRESS`: an open migration receipt exists. Use Retry Zoom setup, not a new save.
   - `REVIEW`: archived Class, legacy Class-level mapping without a Weekly Schedule, missing host, pointers on another account or several open receipts.
   - Bookings: live PENDING/BOOKED ones from today on are `OCCURRENCE_REVIEW`; the rest are `HISTORICAL_RETAIN`. The Class migration never moves a Booking.
   - Other Zoom receipts that mention Account 2 are counted by action and kept as history.
   - `liveDependenciesRemain` says whether anything live still points at old Account 2. It is not approval to retire it.
2. Main Admin opens Edit Class, changes the Weekly Schedule's Zoom account to "Zoom Account 2" and saves. This is the PR #355 flow: receipt in the same batch as the save, then create on Account 4, read back (ID, host, operation marker, link, status, topic, duration, start time, weekly recurrence), then one guarded mapping switch. Teachers get 403. Slots sharing one meeting must move together.
   The temporary Zoom Migration Center (Issue #358, `docs/qa/zoom-migration-center.md`) does the same per selected Class without editing the Class, using the same receipt and engine.
3. If the Class shows "Sync failed" after a move, Retry Zoom setup follows the PR #356 recovery: read-back only, no POST/PATCH/DELETE.
4. The old Account 2 meeting is never PATCHed, cancelled or deleted. The COMMITTED receipt keeps `fromAccount`, `fromMeetingId`, `fromHostId` and `oldMeetingRetained: true` for a separate, approved cleanup.

The known limits listed in `docs/qa/zoom-cross-account-migration.md` apply unchanged (occurrence state on the old series is not copied, pending slot pointer is DISABLED, the old meeting becomes importable after commit).

## Out of scope (not done)

- No Cloudflare secret change, deployment, staging/production migration, live Class migration or provider write.
- Old Account 2 is not disabled, relabelled as legacy in the UI, or removed from any selector.
- Occurrence-specific Bookings on old Account 2 are not migrated.
- The Test environment (`ENVIRONMENT=test`) still only routes Accounts 1 and 2; Account 4 there throws `TEST_ZOOM_ACCOUNT_NOT_CONFIGURED`, as Account 3 does.

## Regression coverage

Automated: `tests/zoom-account-4-migration.test.mjs` (registry and labels, credential isolation and token cache, secret declarations, migration ordering in both chains, SQLite rebuild preserving rows/indexes/triggers, PostgreSQL constraint check, inventory classification, read-only inventory script and workflow, Account 2 to Account 4 migration on SQLite and PostgreSQL with Attendance and Lesson Note preservation, lost POST recovery, failed read-back, Teacher 403, #356 stale-receipt repair with host mismatch, Account 4 host check on occurrence cancel). Existing four-account expectations updated in `tests/zoom-two-account-phase2-phase3.test.mjs`, `tests/zoom-import-qa-occurrence.test.mjs`, `tests/zoom-replacement-components-runtime.test.mjs` and `tests/zoom-account2-fixed-lanes-regression.test.mjs`.

QA families: ZM-08, CLS-03, CLS-04, LES-02, HIS-03, RF-01, CAL-03, INF.

## Staging provider QA (handoff, all NOT RUN)

Needs separate approval for the staging migration, a staging deployment of this branch and real Zoom writes. Record environment, deployed SHA, role, timestamp, steps, observed vs expected and evidence for each.

| ID | Steps | Expected | Result |
| --- | --- | --- | --- |
| A4-01 | Apply PostgreSQL 0039 on staging; run "Verify staging Zoom provider identity" | Both CHECKs list Account 4; `account4BindingsDeclared` and `account4BindingsPresent` true; Account 2 counts unchanged | NOT RUN |
| A4-02 | Main Admin: Import from Zoom | "Zoom Account 2" section loads (OAuth valid), old "Zoom Account 2 (Old)" still loads | NOT RUN |
| A4-03 | Run "Inventory staging Zoom account migration" | Per-Class plan list; review every REVIEW and OCCURRENCE_REVIEW row with the user before any move | NOT RUN |
| A4-04 | Main Admin: move one MIGRATE Class to "Zoom Account 2" | One new meeting on the new account, Class Detail shows it, old Account 2 meeting unchanged in Zoom | NOT RUN |
| A4-05 | Retry Zoom setup twice after A4-04 | No second meeting on the new account | NOT RUN |
| A4-06 | Attendance History, Lesson Notes, Google Calendar events for the moved Class | Unchanged | NOT RUN |
| A4-07 | Join link from Zoom Schedule for a future lesson of the moved Class | New account meeting link | NOT RUN |
| A4-08 | Teacher: try to change a linked slot to the new account | 403, nothing saved | NOT RUN |

Notion writeback: pending.
