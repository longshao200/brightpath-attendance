# Zoom cross-account migration

Requirement: Notion Decision Log, "2026-11-30 Approved: migrate a Class between Zoom provider accounts by creating a new meeting" (Option A).
Baseline main: `1830213222e9be1ffecceb63b675e1c3dc564804`.

Status: source implemented with automated regression tests. Staging deployment and real Zoom provider QA are NOT RUN.

## Behaviour

1. A Main Admin saves Edit Class with a linked Weekly Schedule moved to another Zoom account. The save writes a durable migration receipt (`audit_logs.action = 'ZOOM_ACCOUNT_MIGRATION'`) in the same batch as the Class save. It makes no Zoom call.
2. The Zoom sync step (`sync_saved_class_zoom` or `retry_zoom_class_setup`) runs the receipt through these phases: READY, CREATING (host chosen, recorded before POST), CREATED (new meeting ID recorded), VERIFIED (read back through the target account), COMMITTED.
3. Verification is strict on identity only: meeting ID, the host resolved by `resolveZoomMeetingHost()` on the target account, the operation marker in `agenda`, join URL and status. An identity mismatch is never adopted. Topic, duration, start time and weekly recurrence are compared too, but a difference is a non-blocking `scheduleWarning` on the migration result. Nothing is PATCHed because of it (see "Simplified architecture" below).
4. The mapping swap is one guarded transaction. It updates `zoom_class_mappings` and `class_slot_provider_mappings` to the new account, meeting ID and host, but only if the original mapping, slot schedule and receipt are unchanged since verification.
5. The original meeting is never PATCHed, deleted or cancelled. The COMMITTED receipt keeps `fromAccount`, `fromMeetingId` and `fromHostId` with `oldMeetingRetained: true` for a separate, manually approved cleanup.
6. Any failure keeps the original mapping. The response carries `zoomMigrations` (one entry per switch: `status`, `failureReason`, `scheduleWarning`), `zoomScheduleSync` / `zoomScheduleFailureReason` for every other Weekly Schedule, and `zoomFailureReason` (save sync) or `error` (retry).

## Simplified architecture (PR #371): Strict Zoom Identity + Simple Schedule Sync

BrightPath is the source of truth for the schedule.

| Operation | Path | Provider writes |
| --- | --- | --- |
| Switch Zoom Account (Class Save, Retry) | One Copy & Switch engine (`migrateZoomClassAccount`). Create or reuse the receipt's target meeting from the saved schedule, verify identity, switch the mapping in one guarded transaction | One POST per receipt, never a PATCH. Schedule differences become `scheduleWarning` |
| Edit Date/Time | PATCH the linked meeting, read it back, verify identity and schedule (`zoomScheduleIssues`, duration via `resolveZoomMeetingDuration`) | PATCH on the same Meeting ID; a mismatch fails and keeps the mapping |
| Switch Account + Edit Time | The Class save is written first, so the target is created from the latest saved schedule | One POST, no PATCH |
| Import from Zoom | Unchanged: reuses the exact account + meeting ID | None |
| Pilot host recovery (`RECOVER_HOST`) | Unchanged and strict: a schedule difference blocks the commit | Unchanged |

Removed: the Class Save migration mode that PATCHed the new meeting on a schedule mismatch (`update_new_meeting` step) and the separate `identityOnly` Copy & Switch flag. Class Save and Retry run the same path. The temporary Zoom Migration Center that also used it was removed on 2026-12-31.

If a receipt created its target before a later time edit (for example, read-back failed, then the time was edited and saved), the retry reuses that meeting and reports the start time as a warning. It does not create a second meeting or PATCH it. A later Edit Date/Time save updates it through the normal PATCH path.

Class Save feedback reports each switch apart from schedule sync, for example `Class saved. Zoom account switched to Zoom Account 3. Warning: the Zoom meeting schedule differs from the saved schedule (duration: expected 60 min; Zoom has 45 min); it was not changed automatically.` A committed switch is never reported as "Zoom sync failed".

## Idempotency

- One receipt per Class, original account and meeting, and target account (deterministic ID, `ON CONFLICT DO NOTHING`).
- Every phase change is a compare-and-swap on the receipt, so concurrent retries cannot both POST.
- A lost POST response leaves CREATING. The retry looks for the meeting by its operation marker on the recorded host and never POSTs again. If it can't find exactly one, the migration stays pending and reports that.
- Reverting the account before commit marks the receipt superseded. Choosing the same target again reopens it and reuses any meeting it already created.

## Existing migrated Class recovery (stale Sync failed)

Symptom: Class Detail shows `Zoom · <day> · ZOOM_ACCOUNT_3 · Sync failed` and Retry Zoom setup fails with "The original Zoom meeting mapping changed" or another "original association is retained" message.

The account in that label comes from `class_slot_provider_mappings.provider_account_key`, which the Edit Class save sets to the target account before any Zoom call. It does not prove the mapping moved. "Sync failed" means that pointer is not `ACTIVE` (or the topic snapshot differs).

Cause found in source: the commit batch checked the receipt in its first guard and wrote it in its last statement. On PostgreSQL (READ COMMITTED) a concurrent retry could rewrite the receipt (`VERIFIED` again, new `verifiedAt`) between the two, so the mapping moved to Account 3 while the receipt stayed open. Every later Retry then found an open receipt whose original mapping was gone and failed closed. The receipt is now written first in the batch and the guard checks that it landed, so the swap and the receipt commit together.

Repair: when an open receipt's recorded target meeting and host are already the Class's LINKED mapping on the target account, and the original mapping is no longer linked to the Class, Retry reads that meeting back (GET only) and checks identity, host, operation marker, status and join link. A schedule difference is reported as a warning only. If identity matches, one guarded transaction marks the receipt COMMITTED (`reconciledFromPhase` records the old phase), sets the mapping to MATCHED and re-enables the slot pointers that already name the target account. No POST, PATCH or DELETE on either meeting, and the target mapping's account, meeting and host are not rewritten. If the read-back does not match, nothing changes and the error names the mismatched fields.

Read-only staging checks for one Class (replace `:class_id`; run as a read-only DB session):

```sql
SELECT id, metadata FROM audit_logs WHERE action='ZOOM_ACCOUNT_MIGRATION' AND entity_id=:class_id;
SELECT provider_account_key, zoom_meeting_id, zoom_host_id, class_slot_id, disposition, reconciliation_state, zoom_topic_snapshot FROM zoom_class_mappings WHERE class_id=:class_id;
SELECT pm.slot_id, pm.provider_account_key, pm.external_resource_id, pm.status FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id WHERE ws.class_id=:class_id AND pm.provider='ZOOM';
```

Then GET the receipt's `meetingId` on Account 3 (`GET /v2/meetings/{id}`) and confirm `host_id` equals the receipt's `hostId` and `agenda` is `BrightPath Account Migration <operationId>`. The repair applies only when the mapping row is `ZOOM_ACCOUNT_3` + receipt `meetingId` + receipt `hostId`, LINKED, with no LINKED Account 2 row for that meeting. If the mapping is still on Account 2, the migration is genuinely pending and Retry resumes it with the same new meeting.

## Permissions and scope

- Only the Main Admin can change the Zoom account of a Weekly Schedule that already has a linked meeting (server-side 403 for Teachers and Teacher View). Choosing an account for a slot without a linked meeting is unchanged.
- Slots sharing one recurring meeting must move to the same account together (409). The new meeting carries all of their weekdays.
- The previous delete-then-create path for an account mismatch was removed. A mismatch without a receipt now fails closed and keeps the original.
- Unchanged: Weekly Slot IDs, lesson instances, Attendance, Lesson Notes, Google Calendar (Calendar events carry no Zoom link), other slots and accounts.

## Known limits for review

- Occurrence-level Zoom state recorded on the original meeting is not copied to the new one: Regular soft cancels, restored one-off meetings, V3 pointers. A future Regular that was cancelled on the original series is a live occurrence on the new series.
- While a migration is pending, the moved slot's provider pointer is DISABLED (existing changed-slot behaviour). Occurrence cancel on that slot reports the mapping as missing until the migration commits.
- After commit, the original meeting is no longer reserved by `zoom_class_mappings` and could be imported as another Class.
- A migration stuck in CREATING with no matching meeting needs Main Admin review. The repo's restore flow has the same strict rule.

## Regression coverage

Automated: `tests/zoom-copy-and-switch-sync.test.mjs` (Account 1 to Account 3 and to Account 2 (New), Account 3 to Account 1, Edit Date/Time PATCH, Switch + Edit Time, wrong-host rejection, no arbitrary host, safe retries, Class Save feedback), `tests/zoom-cross-account-migration.test.mjs` (SQLite and PostgreSQL, including the Account 2 to Account 3 stale-receipt recovery with CREATED and VERIFIED receipts and a fail-closed host mismatch), `tests/zoom-class-provider-lifecycle.test.mjs` (inventory updated to three guarded create sites).

QA families: ZM-08, CLS-03, CLS-04, LES-02, HIS-03, RF-01, CAL-03.

## Staging provider QA (handoff, all NOT RUN)

Needs a staging deployment of this branch and separate approval for real Zoom writes. Record environment, deployed SHA, role, timestamp, steps, observed vs expected, and evidence for each.

| ID | Steps | Expected | Result |
| --- | --- | --- | --- |
| MIG-01 | Main Admin: Edit Class, move one linked slot Account 1 to Account 3, Save | One new meeting on Account 3, mapping shows Account 3 and new ID, original meeting unchanged in Account 1 | NOT RUN |
| MIG-02 | Retry Zoom setup twice after MIG-01 | No second meeting on Account 3 | NOT RUN |
| MIG-03 | Teacher: try to change a linked slot's account | 403, nothing saved | NOT RUN |
| MIG-04 | Imported two-weekday meeting, move both slots | One new meeting with both weekdays | NOT RUN |
| MIG-05 | Check Attendance History, Lesson Notes, Calendar events after MIG-01 | Unchanged | NOT RUN |
| MIG-07 | Main Admin: existing Account 2 to Account 3 Class showing Sync failed; run the read-only checks above, then Retry Zoom setup once | Receipt COMMITTED, slot shows Account 3 + meeting, no new meeting on Account 3, Account 2 meeting unchanged, Attendance and Lesson Notes unchanged | NOT RUN |
| MIG-06 | Join link from Zoom Schedule for a future lesson after MIG-01 | New Account 3 meeting link | NOT RUN |

Notion writeback: pending.

## Duration resolution (repair/zoom-migration-duration-resolver)

Import, Account Migration and Edit Date/Time verification now share `resolveZoomMeetingDuration` (`lib/zoom-recurrence.mjs`). Previously, Migration read-back compared only the top-level `duration`, while Import used the first occurrence's duration and silently dropped occurrences with invalid durations.

- Every non-deleted, non-cancelled occurrence counts. Its own positive duration wins; a missing one falls back to a valid top-level duration.
- Any explicit invalid duration (occurrence or top-level) fails closed. Conflicting effective occurrence durations fail closed.
- With no applicable occurrences, a valid top-level duration is used; recurrence validation is unchanged.
- A top-level duration that differs from consistent occurrence durations is diagnostic only (`topLevelMismatch`).
- In Account Migration a duration difference is a warning (see above); after an Edit Date/Time PATCH it fails the sync.
- Diagnostics (`expectedDuration`, `topLevelDuration`, `occurrenceDurations`, `resolvedDuration`, `reason`) are numbers and reason codes only. They appear in the `zoom_class_account_migration_failed` server log and, summarized, in Class Save feedback, for example `duration: expected 60 min; Zoom occurrences have different durations, occurrences 60/45 min`. No provider text, join URLs or credentials are included.

Automated: `tests/zoom-duration-resolver.test.mjs` (SQLite and PostgreSQL end to end).

| ID | Steps | Expected | Result |
| --- | --- | --- | --- |
| MIG-08 | Main Admin: Retry Zoom setup on a migration that failed with `duration` (read-only receipt check first) | Commits; if the target's occurrences differ from the saved duration the notice shows a schedule warning naming expected and occurrence minutes, and the target meeting is not PATCHed | NOT RUN |
| MIG-09 | Main Admin: Edit Class, move a linked slot Account 1 to Account 3 and change its time in one Save | One new Account 3 meeting at the new time; no PATCH on either meeting; notice says "Zoom account switched to Zoom Account 3." | NOT RUN |
| MIG-10 | Main Admin or Teacher: Edit Date/Time of a linked slot (no account change) | Same Meeting ID PATCHed to the new time; slot shows Synced | NOT RUN |
