# Zoom cross-account migration

Requirement: Notion Decision Log, "2026-11-30 Approved: migrate a Class between Zoom provider accounts by creating a new meeting" (Option A).
Baseline main: `1830213222e9be1ffecceb63b675e1c3dc564804`.

Status: source implemented with automated regression tests. Staging deployment and real Zoom provider QA are NOT RUN.

## Behaviour

1. A Main Admin saves Edit Class with a linked Weekly Schedule moved to another Zoom account. The save writes a durable migration receipt (`audit_logs.action = 'ZOOM_ACCOUNT_MIGRATION'`) in the same batch as the Class save. It makes no Zoom call.
2. The Zoom sync step (`sync_saved_class_zoom` or `retry_zoom_class_setup`) runs the receipt through these phases: READY, CREATING (host chosen, recorded before POST), CREATED (new meeting ID recorded), VERIFIED (read back through the target account), COMMITTED.
3. Verification checks meeting ID, host, the operation marker in `agenda`, join URL, status, topic, duration, start time and weekly recurrence. A schedule mismatch on the new, unlinked meeting gets one PATCH and a second read-back. An identity mismatch is never adopted.
4. The mapping swap is one guarded transaction. It updates `zoom_class_mappings` and `class_slot_provider_mappings` to the new account, meeting ID and host, but only if the original mapping, slot schedule and receipt are unchanged since verification.
5. The original meeting is never PATCHed, deleted or cancelled. The COMMITTED receipt keeps `fromAccount`, `fromMeetingId` and `fromHostId` with `oldMeetingRetained: true` for a separate, manually approved cleanup.
6. Any failure keeps the original mapping. The response carries `zoomFailureReason` (save sync) or `error` (retry), plus `zoomMigrations`.

## Idempotency

- One receipt per Class, original account and meeting, and target account (deterministic ID, `ON CONFLICT DO NOTHING`).
- Every phase change is a compare-and-swap on the receipt, so concurrent retries cannot both POST.
- A lost POST response leaves CREATING. The retry looks for the meeting by its operation marker on the recorded host and never POSTs again. If it can't find exactly one, the migration stays pending and reports that.
- Reverting the account before commit marks the receipt superseded. Choosing the same target again reopens it and reuses any meeting it already created.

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

Automated: `tests/zoom-cross-account-migration.test.mjs` (SQLite and PostgreSQL), `tests/zoom-class-provider-lifecycle.test.mjs` (inventory updated to three guarded create sites).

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
| MIG-06 | Join link from Zoom Schedule for a future lesson after MIG-01 | New Account 3 meeting link | NOT RUN |

Notion writeback: pending.
