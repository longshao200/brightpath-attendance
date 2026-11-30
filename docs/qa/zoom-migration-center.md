# Zoom Migration Center (temporary, Main Admin)

Requirement: GitHub Issues #362 (direct Copy & Switch, supersedes strict schedule verification) and #358 and the Notion Decision Log entries of 2026-11-30 ("Approved: temporary in-system Zoom Account Migration Center (Option A)", the two soft-retention clarifications, and "Migration copy must preserve the same Class name and basic information").
Copy & Switch baseline main: `a8034ac26b558e82bec5fd0022e3f67f722363b4`.

Status: source implemented with automated regression tests. No database migration is needed. Staging deployment and real Zoom provider QA are NOT RUN.

## What it does

Main Admin opens "Zoom Migration Center" in the sidebar. The page lists every Class that still uses the old Zoom Account 2 (`ZOOM_ACCOUNT_2`) or has a migration receipt toward the new Zoom Account 2 (`ZOOM_ACCOUNT_4`), with counts for Ready to migrate, In progress, Completed and Needs review. The owner selects Classes and clicks Copy & Switch (or Resume) directly, with no confirmation dialog or verification screen. Nothing migrates automatically.

For each selected Class the browser sends one request. The server:

1. Re-reads the Class from the database and classifies it with `lib/zoom-account-inventory.mjs` (through `lib/zoom-migration-center.mjs`). Only `classId` comes from the client. Source and target accounts are server constants.
2. For a Ready Class, writes the same receipt Edit Class writes (`planZoomAccountMigrations`, deterministic ID per Class + old meeting + target) and moves the Weekly Slot pointer to Account 4 as DISABLED, in one guarded batch. The batch aborts if the Class is no longer ACTIVE, the old mapping or host changed, or a concurrent request wrote a different receipt; in that last case the request resumes the receipt that won.
3. Runs only those receipts through the existing engine (`runZoomAccountMigrations` in `lib/zoom-class-sync.ts`, which calls the PR #355 `migrateZoomClassAccount` and its PR #356 recovery). For this entry point only, it checks target identity, not topic, duration, start time or recurrence. It never PATCHes the target or repeatedly GETs it to verify schedule equivalence. Normal Edit Class sync retains its existing checks. It does not retire or create any other meeting of the Class.
4. Returns the Class row re-read from the database, so the page shows persisted state, not an optimistic one. The Main Admin's views reload in place, and the Class's Teachers get the same live refresh a saved Class's Zoom sync sends (`worker/index.ts`).

A batch is a sequence of these single-Class requests. One Class failing does not stop or change the next one.

## What is preserved

The Class record is never written by this flow: same Class ID, name, subject, notes, Teaching Team, Students, Weekly Slot IDs, lessons, Attendance, Lesson Notes and Google Calendar links. Only `zoom_class_mappings`, `class_slot_provider_mappings` and the receipt change, and only after the new meeting is read back and verified (target account, ID, host, operation marker, live status and join link). Schedule equivalence is not verified; the page says so explicitly.

The new meeting uses BrightPath's own data: topic "Class name · subject" and the active Weekly Slot schedule. The page lists what is not copied: the old Meeting ID, link and passcode, the old host, the old agenda (the new agenda holds the verification marker) and meeting settings such as waiting room, recording, alternative hosts and registration.

The old Account 2 meeting is never PATCHed, cancelled or deleted. The old provider key, credentials and receipts stay.

## Not migrated here

- REVIEW Classes (archived, missing host, legacy Class-level mapping, pointer on another account, several open receipts). Shown with reasons, no action.
- A Class with an open Edit Class move from old Account 2 to any account other than Account 4. Shown for review; the page never resumes or redirects it.
- Occurrence-specific Replacement and Extra Bookings on old Account 2. Counted per Class and in the summary, left on the old account.
- Orphan slot pointers. Counted only.

## Hiding the page later

Delete the `zoomMigration` nav entry in `app/page.tsx` (and optionally the route and component). No data is tied to the page: receipts, mappings, provider identities and Zoom meetings stay.

## Known limits

- Meeting settings are not read from the old meeting or copied. This follows the current engine; extending it would change the #355 verification contract and needs its own decision.
- The topic is BrightPath's "name · subject", not the old meeting's own topic if someone renamed it in Zoom.
- A Class with two old Account 2 meetings gets one receipt and one new meeting per old meeting, all in one request.
- The limits in `docs/qa/zoom-cross-account-migration.md` still apply (old occurrence edits are not copied; the old meeting becomes importable once the move commits).

## Regression coverage

`tests/zoom-migration-center.test.mjs` (SQLite and PostgreSQL fixtures with a fake Zoom API):

- Teacher, Main Admin in Teacher View and signed-out requests get 403/401 on GET and POST with no write and no Zoom call.
- GET writes nothing and calls no provider.
- One Class: one POST on Account 4, read-back before the switch, same Class and history, client-supplied accounts/IDs ignored, old meeting untouched, repeated click makes no call.
- Two Classes in one batch: the failing one keeps its old mapping with an open receipt, the other completes; retry creates no extra meeting.
- Lost POST response, concurrent clicks, superseded receipt: never more than one meeting.
- Host/meeting/operation/status/join-link mismatch on read-back keeps the old active mapping. A CREATED target with different topic, duration, start time and recurrence switches using that exact meeting, one GET and no POST or PATCH. Class/history snapshots remain identical.
- REVIEW, unknown Class, empty `classId` and unknown action are refused without writes.
- Open 2 -> 3 move is left alone.
- #356 recovery commits with GETs only even when the target schedule differs. Source pins require direct actions without a confirmation dialog and explicit schedule-verification limitation.
- Bookings on old Account 2 are untouched.

## Staging provider QA (handoff, all NOT RUN)

Needs separate approval for a staging deployment of this branch and real Zoom writes. PostgreSQL 0039 (Account 4 CHECK) must already be applied. Record environment, deployed SHA, role, timestamp, steps, observed vs expected and evidence for each.

| ID | Steps | Expected | Result |
| --- | --- | --- | --- |
| MC-01 | Teacher account: open `/api/zoom-migration-center` and POST `migrate_class` | 403 both, no receipt written | NOT RUN |
| MC-02 | Main Admin: open Zoom Migration Center | Rows and counts match the "Inventory staging Zoom account migration" workflow output | NOT RUN |
| MC-03 | Migrate one Ready test Class | Creation request sends the Class topic and schedule (or reuses recorded target); one target GET checks identity, no PATCH; Class Detail shows target; old meeting unchanged in Zoom | NOT RUN |
| MC-04 | Click Copy & Switch again, refresh, click Resume | No second meeting on the new account | NOT RUN |
| MC-05 | Select two Ready test Classes, migrate | Each completes or fails on its own; summary counts match | NOT RUN |
| MC-06 | Attendance History, Lesson Notes, Students, Teacher and Google Calendar events of the moved Class | Unchanged | NOT RUN |
| MC-07 | Zoom Schedule join link for a future lesson of the moved Class | New account meeting link | NOT RUN |
| MC-08 | A REVIEW row (for example an archived Class) | No action offered; POST returns 409 | NOT RUN |

Notion writeback: pending.

## Diagnosing a stuck Class (Staging incident 2026-11-30)

Class "2027 S1-S3 高中英文 (English)补习【Tarran老师】" (`9c569f34-…`), old meeting `89136577092`, showed IN_PROGRESS / READY / "Zoom could not complete the migration request." on deployed `e2b945f`.

Read-only database evidence (12:17:46 UTC): one attempt; receipt still exactly the original READY state with no `hostId` or `meetingId`; old Account 2 mapping LINKED and MATCHED; slot pointer moved to Account 4 and DISABLED; no Account 4 meeting, mapping, booking or other receipt anywhere on staging. Account 4 had never completed a provider call before this attempt.

What the code allows from that state: a Zoom error with an HTTP status other than 401, 403 or 429 while getting the Account 4 token or listing its hosts, or an explicit 400/404/422 rejection of the create call (which resets the receipt to READY). In every case no Account 4 meeting was created; a lost or timed-out create would have left the receipt in CREATING.

The exact status and Zoom code are only in the Worker logs (`zoom_class_account_migration_failed`: `phase`, `providerStatus`, `providerCode`; `brightpath_zoom_http_timing` with `providerAccountKey: "ZOOM_ACCOUNT_4"`; `zoom_token_scope_check` appears only if the token call succeeded). From this change on, the failure reason itself names the step and carries the HTTP status and Zoom code.

Recovery, in order, without resetting the receipt or touching mappings:

1. Read the Worker log lines above for 12:17-12:18 UTC.
2. Read-only check: Main Admin opens Import from Zoom. It makes the same Account 4 token and host-list calls with GET only. "Zoom Account 2 (New)" must load.
3. In the Zoom Marketplace, check the Account 4 Server-to-Server OAuth app is activated and has the same scopes as the working Account 3 app (user list, meeting read, meeting write). This checks create permission without creating a meeting.
4. After fixing the account, press Resume once for this Class. The READY receipt is reused; the compare-and-swap allows one create at most.

Leave the Class IN_PROGRESS until then. Its first lesson is 2027-01-02, so nothing is affected before that date. Moving it back to Account 2 through Edit Class is not recommended, because the follow-up Zoom sync may PATCH the old meeting.
