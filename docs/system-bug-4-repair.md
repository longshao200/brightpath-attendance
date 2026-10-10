# System bug 4 repair and staging handoff

Baseline: freshly fetched `origin/main` at `125876fb8d6ce645aade53804d78fd6cab0627cc` (PR #195). PRs #192–195 already contain shared Teaching Team operations, required Teacher selection, simplified cancellation, enrolment/auth repairs and compact date controls. The latest Notion Current Requirements and 10 October acceptance checklist were checked; older Substitute requirements are superseded.

## Evidence and limits

`System bug 4.docx` was not attached or available in the workspace. Its text and screenshots are **BLOCKED pending upload**. The numbered user report guided local investigation, not a claimed review of screenshots. No staging database, deployment logs, real Zoom or Google Calendar calls, deployments or production migrations were used. Local findings below do not establish the exact cause of an unobserved staging failure.

## Findings and changes

| Area | Confirmed local finding and repair |
| --- | --- |
| Booking Calendar schema | Both schema definitions and existing SQLite `0015_calendar_recipients` / PostgreSQL `0019_calendar_recipients` migrations and journals already define `zoom_booking_requests.calendar_sync_enabled`. Deployment previously had no schema readiness gate. Missing-column requests now return `503 SCHEMA_NOT_READY` before provider calls. The migration runner rejects Calendar column/history drift; deployment verifies the required migration and recipient schema read-only against the configured/deployed Worker database identity. The actual staging migration status is unverified. |
| Edit Regular start date | Moving a slot away and back permanently excluded earlier materialized cancellations and could move its eight-occurrence window into December. New schedule retirements have audit receipts; only those exact, still-eligible rows can resume with the same occurrence/slot identity. User cancellations, REPLACED rows, siblings and OPEN/CLOSED history remain protected. Unaudited legacy cancellations are intentionally not reactivated without evidence. |
| Calendar lifecycle | Restore's Class-level OFF early return also skipped independently enabled Extra/Replacement lessons. Restore now excludes disabled Regular lessons while processing enabled Extra/Replacement for their responsible teachers. Existing per-recipient mappings, switch/connection checks, deferred work, exact Replacement restoration and reconciliation remain intact. Fake providers cover failure persistence, teammate retry to the original target and duplicate prevention. |
| Enrol freshness | Roster/count already returned server-confirmed updates, but Students' Classes cells did not. Enrol/remove now return the student's authoritative membership projection in the same database batch; the client immediately updates list and selected Student while existing response-version guards reject stale refreshes. |
| Same-name QR | Names with multiple enrolled matches previously always failed. The public page now requests only the student's own registered School and Level when needed. The API matches those privately and never publishes candidates/roster/IDs. Still-indistinguishable records require teacher assistance. Repeated QR submissions return the existing record, preserve teacher corrections and do not inflate counts; only untouched PENDING placeholders can become QR Present. |
| Attendance total | The live header counted only QR check-ins. It now shows `Present X/Y` from PRESENT/LATE statuses, including Teacher Update. QR provenance remains a separate count and stored source, including after correction. |
| Zoom Class Detail | The drawer always offered an entry even for teachers viewing the organisational Zoom board without Class access. It now uses the server's saved-team/legacy-owner/Main Admin permission projection. Existing API rejection of unauthorised Class access remains unchanged. |
| Class Student List | The preview rendered a roster only for a single chosen Class; All Classes / All My Classes had none. It now renders every already-authorised Class, deduplicated current active rosters and empty Classes. The PDF API already correctly scopes all authorised Classes and current rosters; month semantics, filenames and renderer were preserved. |

No Substitute permissions, Zoom Import changes, automatic rescheduling, series replacement or provider-policy changes were introduced.

## Schema dependency and operator steps (not executed)

No new migration is required. Existing SQLite `0015_calendar_recipients` and PostgreSQL `0019_calendar_recipients` are required dependencies. Both were exercised locally; the PostgreSQL runner applied the missing Calendar migration once and applied zero on repeat against PGlite.

For an authorised manual Calendar schema investigation (not part of the deploy workflow):

1. Record the deployed Worker SHA and verify its Hyperdrive database identity against the migration target. Use `node scripts/inspect-staging-migration-state.mjs` with staging read credentials; do not publish connection strings or tokens.
2. Inspect canonical `drizzle.__drizzle_migrations` hashes, the physical booking column (`integer NOT NULL DEFAULT 0`), recipient unique index and Calendar transition table. `node scripts/verify-staging-calendar-schema.mjs` is read-only and fails for pending migration, drift or mismatched/unconfirmed Worker identity.
3. If `0019` is genuinely pending, an authorised operator must review the complete pending dependency plan, back up the target and run the existing `npm run db:migrate:staging` against that verified target. This repair did **not** execute that command against staging. Do not blindly replay the chain or insert a journal hash to mask a mismatch; drift requires a separately reviewed reconciliation.
4. Re-run read-only inspection and schema verification. Supply existing staging read credentials securely to the standalone diagnostic. Missing credentials or schema readiness fail the manual diagnostic; staging deployment no longer runs or depends on this database check. Runtime `SCHEMA_NOT_READY` protection remains active.

## Local validation and PDF inspection

Behaviour tests exercise real route/action SQL against local SQLite, actual React components, local PostgreSQL migration execution and fake providers. They cover shared-team access/denial, selected teacher targets, exact materialization identities, Calendar switches/connections/failure/retry/idempotency, enrolment projection with a stale response, same-name/private QR resolution and concurrent repeats, manual/QR counts, and all-Class preview/PDF scope.

Final local checks: focused tests **122/122**, full `npm test` **929/929** (including build), standalone build passed, lint **0 errors / 6 pre-existing warnings**, `git diff --check` and conflict-marker scan passed. No tests were skipped.

The real PDF endpoint generated an Admin five-page PDF and Teacher four-page PDF with a 66-student roster, duplicate enrolment, a CJK name and empty Classes. All pages were rendered and viewed: authorised rosters, continued rows, Class boundaries and empty-Class output were present; the Teacher PDF excluded the private Class. Local Poppler font substitution shows existing spacing/missing separator glyph artefacts (CJK renders with Noto substitution). The existing PDF font/renderer was not changed, and browser/staging PDF appearance remains unverified. Generated PDFs and images are local scratch artifacts under `work/system-bug-4/pdf/`, not deployed content.

## Remaining staging evidence / combined retest

- Upload the original DOCX for a complete screenshot comparison.
- For the schema error: deployed SHA, sanitized API status/code, migration tag/hash and column/index state, plus database identity comparison. Never include tokens/connection strings.
- For the missing Regular: Class/slot/occurrence IDs, saved start date/time and timezone, returned detail query bounds, cancellation reason/audit receipt, OPEN/CLOSED and Replacement state. Old unaudited rows need reviewed evidence before reactivation; there is no bulk history rewrite.
- For Calendar: exact lesson/teacher/calendar mapping IDs, switch and connection availability, deferred task outcome and sanitized provider HTTP status/code. ON alone does not prove connection or SYNCED.
- Once an authorised deployment and required migration are complete, run one combined retest of Enrol list/roster/count freshness, same-name QR and Teacher corrections, shared-team Class access, Class Detail/Dashboard/Timetable/Zoom Schedule consistency, Extra/Replacement and eligible lifecycle Calendar retry, and All Classes / All My Classes preview plus downloaded PDF. Do not mark the Notion acceptance checklist PASS based on local mocks.
