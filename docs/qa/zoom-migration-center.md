# Zoom Migration Center (temporary, Main Admin)

Requirement: GitHub Issues #362 (direct Copy & Switch, supersedes strict schedule verification) and #358 and the Notion Decision Log entries of 2026-11-30 ("Approved: temporary in-system Zoom Account Migration Center (Option A)", the two soft-retention clarifications, and "Migration copy must preserve the same Class name and basic information").
Copy & Switch baseline main: `a8034ac26b558e82bec5fd0022e3f67f722363b4`.

Status: source implemented with automated regression tests. No database migration is needed. Staging deployment and real Zoom provider QA are NOT RUN.

## What it does

The UI is hidden by default. When re-enabled using the flag below, the following flow is available to Main Admin only.

Main Admin opens "Zoom Migration Center" in the sidebar. The page lists every Class that still uses the old Zoom Account 2 (`ZOOM_ACCOUNT_2`) or has a migration receipt toward the new Zoom Account 2 (`ZOOM_ACCOUNT_4`), with counts for Ready to migrate, In progress, Completed and Needs review. The owner selects Classes and clicks Copy & Switch (or Resume) directly, with no confirmation dialog or verification screen. Nothing migrates automatically.

For each selected Class the browser sends one request. The server:

1. Re-reads the Class from the database and classifies it with `lib/zoom-account-inventory.mjs` (through `lib/zoom-migration-center.mjs`). Only `classId` comes from the client. Source and target accounts are server constants.
2. For a Ready Class, writes the same receipt Edit Class writes (`planZoomAccountMigrations`, deterministic ID per Class + old meeting + target) and moves the Weekly Slot pointer to Account 4 as DISABLED, in one guarded batch. The batch aborts if the Class is no longer ACTIVE, the old mapping or host changed, or a concurrent request wrote a different receipt; in that last case the request resumes the receipt that won.
3. Runs only those receipts through the existing engine (`runZoomAccountMigrations` in `lib/zoom-class-sync.ts`, which calls the PR #355 `migrateZoomClassAccount` and its PR #356 recovery). It checks target identity, not topic, duration, start time or recurrence. It never PATCHes the target or repeatedly GETs it to verify schedule equivalence. Since PR #371, Edit Class sync runs the same Copy & Switch path: schedule differences are only reported as a warning (see `docs/qa/zoom-cross-account-migration.md`). It does not retire or create any other meeting of the Class.
4. Returns the Class row re-read from the database, so the page shows persisted state, not an optimistic one. The Main Admin's views reload in place, and the Class's Teachers get the same live refresh a saved Class's Zoom sync sends (`worker/index.ts`).

A batch is a sequence of these single-Class requests. One Class failing does not stop or change the next one.

## What is preserved

The Class record is never written by this flow: same Class ID, name, subject, notes, Teaching Team, Students, Weekly Slot IDs, lessons, Attendance, Lesson Notes and Google Calendar links. Only `zoom_class_mappings`, `class_slot_provider_mappings` and the receipt change, and only after the new meeting is read back and verified (target account, ID, host, operation marker, live status and join link). Schedule equivalence does not block the switch; the page says so explicitly, and a difference is returned as `scheduleWarning`.

The new meeting uses BrightPath's own data: topic "Class name · subject" and the active Weekly Slot schedule. The page lists what is not copied: the old Meeting ID, link and passcode, the old host, the old agenda (the new agenda holds the verification marker) and meeting settings such as waiting room, recording, alternative hosts and registration.

The old Account 2 meeting is never PATCHed, cancelled or deleted. The old provider key, credentials and receipts stay.

## Not migrated here

- REVIEW Classes (archived, missing host, legacy Class-level mapping, pointer on another account, several open receipts). Shown with reasons, no action.
- A Class with an open Edit Class move from old Account 2 to any account other than Account 4. Shown for review; the page never resumes or redirects it.
- Occurrence-specific Replacement and Extra Bookings on old Account 2. Counted per Class and in the summary, left on the old account.
- Orphan slot pointers. Counted only.

## Reversible UI visibility

`lib/ui-feature-flags.ts` sets `UI_FEATURE_FLAGS.zoomMigrationCenter` to `false` by default. This hides the shared desktop/mobile sidebar item and blocks navigation and rendering of the internal `zoomMigration` view in `app/page.tsx`. There is no standalone Migration Center page route or query-string entry point.

To restore the UI, set the flag to `true` and rebuild through the normal reviewed release process. The existing Main Admin role restriction still applies, including Teacher View exclusion. This flag controls UI availability only; the existing authenticated API and internal recovery actions remain available under their unchanged server authorization.

Do not remove the component, backend route or migration helpers. Receipts (including unresolved and archived records), mappings, account/meeting IDs, migration status, recovery logic and provider records remain unchanged. Toggling the flag performs no database write or Zoom call.

Visibility handoff (MC-01, MC-02, MC-08 / AUTH, RF): on the exact approved deployed SHA, record environment, role, timestamp and screenshots for desktop and mobile with the flag off; confirm no sidebar item or migration-page request. In a separately approved flag-on build, verify Main Admin can open the page while Teacher and Main Admin in Teacher View cannot. Inspect existing unresolved/archived rows read-only; do not click Copy & Switch, Resume or recovery actions. Staging/provider validation for this visibility change is NOT RUN.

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

## Issue #364 host routing and Tarran recovery

Add these plain-text vars to `brightpath-attendance-staging` at the next approved release. They are declared under `vars` in `wrangler.staging.jsonc`.

| Worker variable | Value |
| --- | --- |
| `ZOOM_ACCOUNT_1_HOST_EMAIL` | `onlinezoomtuition@gmail.com` |
| `ZOOM_ACCOUNT_3_HOST_EMAIL` | `onlinezoomtuition03@gmail.com` |
| `ZOOM_ACCOUNT_4_HOST_EMAIL` | `onlinezoomtuition02@gmail.com` |

Keep each provider's existing S2S Account ID, Client ID and Client Secret. Account 2 has no new binding. Its default Gmail happens to be the same as Account 4's, and it resolves that user with its own Account 2 token. It still supports a Basic host, and an explicit saved legacy host is checked against its own account's active user list. A fresh meeting requires a unique active, eligible host in the selected account. Existing imported/linked meetings keep their stored provider identity.

After an approved staging deployment and authorization to create a real Zoom test meeting:

1. Verify the three Worker vars and each provider's existing Zoom app access to list users, create meetings for its configured host and read back the result. Create approved test meetings through the normal paths and confirm their hosts in Zoom. Confirm old Account 2 and new Account 2 requests return the intended user under their own credentials, even when the Gmail matches.
2. As Main Admin in Admin View, open the Migration Center and use its read-only response to obtain the existing Tarran Class ID. Verify the completed row shows source `89136577092` and target `87401425288`. Record the current Weekly Slot IDs, join link, Attendance, Lesson Notes and Calendar records.
3. In that signed-in staging tab, run the explicit recovery request below with the verified Class ID. The server requires the completed migration receipt, the exact linked misrouted meeting and its active Weekly Slot pointers. It checks the current misrouted host, creates under Account 4's configured Gmail, and verifies the new meeting's host, operation marker, schedule and join link before switching the mapping. Both existing meetings and the original completed receipt are retained.

```js
const response = await fetch("/api/zoom-migration-center", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action: "recover_tarran_host", classId: "<existing Tarran Class ID>" }),
});
console.log(response.status, await response.json());
```

4. If creation or verification is interrupted, repeat the same request for the same Class. The durable receipt retains the target ID or lets the server find the meeting by its operation marker under the intended host. An uncertain POST, a missing recorded target, or a changed mapping requires review if retry cannot confirm the target. Recovery does not issue another create in those cases.
5. Reload Migration Center, Class Detail, Zoom Schedule and Timetable. Verify the corrected meeting ID and future Join link, and confirm the meeting opens under `onlinezoomtuition02@gmail.com` in Zoom. Verify both existing meetings still exist with their original hosts. Check the Class, Teacher and Students, Weekly Slot IDs, Attendance, Lesson Notes and Google Calendar against the pre-run snapshot. Repeat the recovery request to verify it returns the same meeting ID. Leave both existing Zoom meetings in place for owner review.

### Recovery of the second CREATED pilot

For Class “2027 S1C 高一商科经济学补习 [许老师]”, the existing CREATED receipt names old Account 2 meeting `82704222860` and wrong-host Account 4 meeting `83637823619`. Normal verification rejects its previous host ID after host routing is corrected.

After an approved release, an authorized Main Admin can send the same-origin request below using the existing Class ID.

```js
const response = await fetch("/api/zoom-migration-center", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action: "recover_created_host", classId: "<existing Economics Class ID>" }),
});
console.log(response.status, await response.json());
```

The action validates the exact CREATED receipt, old Account 2 mapping and disabled Account 4 Weekly Slot pointers. It resolves Gmail 02 through Account 4's OAuth context and confirms the existing target has the recorded wrong host. It retains the previous attempt inside the durable receipt before creating a replacement with a new operation marker. A lost POST response resumes that marker under the correct host. Repeated completed requests return the same target. The verified replacement and slot pointers publish in the existing guarded transaction.

Manual QA must confirm both existing meetings retain their original settings, the replacement belongs to Gmail 02, and the Class ID, basic information, Teacher, Students, Weekly Slot IDs, Attendance, Lesson Notes and Google Calendar match the pre-recovery snapshot. Check interrupted recovery, repeated requests and Class Detail/Zoom Schedule links. The Tarran action remains `recover_tarran_host`.

## Revert to the original old Zoom Account 2 meeting (owner request 2026-12-07)

Requirement: the owner asked to move all Classes that were moved from old Zoom Account 2 (`ZOOM_ACCOUNT_2`) to new Zoom Account 2 (`ZOOM_ACCOUNT_4`) back to old Zoom Account 2, and chose to re-link each Class to its **original** old-account meeting (same Meeting ID and join link students already had) rather than create new meetings. This reverses the 2026-11-30 Decision Log replacement requirement; Notion was not readable from this session, so the Decision Log writeback is pending.

Status: source implemented with automated regression tests (`tests/zoom-account2-revert.test.mjs`). No database migration. Staging deployment and real Zoom provider QA are NOT RUN.

### What it does

Two Main Admin, same-origin actions on `/api/zoom-migration-center`, each taking only `classId`:

- `revert_preview`: database reads plus one GET of each original meeting on old Zoom Account 2. Writes nothing.
- `revert_to_source`: for each COMMITTED `ZOOM_ACCOUNT_2 -> ZOOM_ACCOUNT_4` receipt of the Class (following a committed host recovery such as Tarran's to the meeting actually linked), it re-checks everything and then, in one guarded batch, marks the migration receipt `revertedAt`, writes a `ZOOM_ACCOUNT_REVERT` receipt (`zoom-account-revert:<migration receipt id>`), switches the LINKED mapping back to the original account, meeting and host, and points the Weekly Slot pointers back (`ACTIVE`). A repeated or concurrent request reverts once.

Zoom is only read. No meeting is created, edited, cancelled or deleted: the original meeting, the new-account meeting and any misrouted meeting all stay in Zoom for a separate cleanup decision.

### Fail closed (REVIEW, nothing written)

Archived or missing Class; incomplete receipt or unknown original host; the new-account mapping or the moved Weekly Schedules changed; the original meeting is already mapped elsewhere; a live upcoming Replacement/Extra on the new meeting (or any live RECURRING booking on the new account); upcoming lesson-level Zoom state (Lifecycle V3, Restore, occurrence cancel) referencing the new meeting; original meeting missing, different host, not recurring, deleted/cancelled, without a join link, or with no upcoming dates; old Zoom Account 2 token/API refused (reason carries HTTP status and Zoom code).

Schedule differences between the original meeting and the current Weekly Schedule (topic, duration, start time, weekdays) are returned as `scheduleWarning` and do not block. The mapping's topic snapshot is set to the original meeting's actual topic.

### Known limits

- Occurrence edits made on the new meeting since the move (soft cancels, restores) do not exist on the original meeting; upcoming ones block the revert, past ones are history.
- Live one-off Replacement/Extra meetings on the new account stay there (counted as `liveOneOffBookingsOnNewAccount`).
- A later Edit Class save may rename the original meeting to `Class name · subject`, as for any linked meeting.
- A reverted Class shows NEEDS_REVIEW / `MIGRATION_REVERTED` in the Migration Center and inventory; moving it forward again is refused with 409 until separately reviewed.

### Runbook (after an approved release)

In a signed-in Main Admin tab (Admin View) on staging, one Class at a time:

```js
const call = (action, classId) => fetch("/api/zoom-migration-center", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, classId }) }).then(async r => [r.status, await r.json()]);
await call("revert_preview", "<classId>");   // review status, reasons and scheduleWarning with the owner
await call("revert_to_source", "<classId>"); // only after the owner approves this Class
```

### Staging provider QA (handoff, all NOT RUN)

| ID | Steps | Expected | Result |
| --- | --- | --- | --- |
| RV-01 | Teacher and Main Admin in Teacher View: POST `revert_preview` / `revert_to_source` | 403, nothing written | NOT RUN |
| RV-02 | Main Admin: `revert_preview` for each moved Class | READY or REVIEW with reasons; no write; Worker logs show only GETs on old Account 2 | NOT RUN |
| RV-03 | Main Admin: `revert_to_source` for one READY Class | Class Detail and Zoom Schedule join link show the original old-account meeting; both meetings unchanged in Zoom | NOT RUN |
| RV-04 | Repeat RV-03 request | REVERTED, no Zoom call | NOT RUN |
| RV-05 | Attendance History, Lesson Notes, Students, Teacher, Weekly Slot IDs, Google Calendar of the reverted Class | Unchanged | NOT RUN |
| RV-06 | Re-run "Inventory staging Zoom account migration" | Reverted Classes listed on old Account 2 as REVIEW / `MIGRATION_REVERTED` | NOT RUN |

Notion writeback: pending.
