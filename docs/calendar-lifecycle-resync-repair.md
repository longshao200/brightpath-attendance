# Calendar lifecycle retry repair

Base: `origin/main` at `2f301b9`; branch: `repair/calendar-lifecycle-resync`.

## Confirmed behavior and gaps

Main already restores the exact Regular lesson on Remove Replacement, materializes future Regular lessons on Class Restore, and schedules deferred Calendar sync. Those flows and the existing provider mapping/reconciler are retained.

Running the baseline route against local SQLite and a fake Google provider confirmed:

- Connected Archive/Restore creates 16 future Regular events across two Sunday Slots. The restore/materialization flow itself is working in this reproduction.
- Unconnected Restore makes zero provider requests but incorrectly reports `PENDING`. Auto Sync On is a preference, not proof of Google connection.
- If original-lesson event recreation fails after Remove Replacement, the exact Regular is ACTIVE and its Calendar mapping is FAILED. Repeating Remove returns unchanged without retrying the original event; it remains missing.

The screenshot's actual staging incident root cause is **BLOCKED**. A `Calendar Not Connected` badge does not establish a failed connected-provider request. It also cannot be inferred from Zoom Account 2's status.

## Changes

- Lifecycle feedback checks the effective teacher's Google connection separately from sync preferences. It reports missing connection rather than promising pending sync; mixed connected/unconnected lessons report both states.
- Repeating Remove Replacement defers sync only for its exact, already-active, unended Regular source. It never restores an independently cancelled source or creates sibling occurrences.
- Class details exposes Calendar retry for existing future Regular lessons, plus an exact lesson retry. The authorized endpoint reuses the bounded existing Google synchronizer, without materializing lessons or performing Zoom work.
- Feedback preserves successful lifecycle mutation, explains missing connection and reconnect requirements, and points to retry. Persisted FAILED mappings remain visible through the existing authoritative Class status.
- Existing lesson IDs, Replacement links, and event ownership/generation rules are unchanged. Tombstone recovery and ambiguous-create retry use the existing reconciler.

## Deployment inspection

Read-only Cloudflare inspection found staging Worker `brightpath-attendance-staging` deployment `f9f00868-3ea8-43ec-8270-bdedfa780855`, serving version `06917601-73c7-4fd5-ac06-b6dc242b85f4` at 100%. Deployment creation: 2026-10-09 16:11:24 MYT (08:11:24 UTC).

Version metadata does not include a git SHA. GitHub workflow-run API access was forbidden, so correspondence between this deployment and current main remains unverified. No deployment was performed.

## Verification

- Fake-provider runtime coverage: connected/unconnected Remove Replacement and Archive/Restore; exact source versus sibling Slot; durable failure and reconnect; repeated retries; stable mapping identity; cancelled event recovery; remote create preceding failed local mapping write; unauthorized/foreign/terminal lessons; opt-out; authoritative status and UI feedback.
- Focused tests: 96 passed, 0 failed/skipped.
- Full `npm test` (including build): 820 passed, 0 failed/skipped. Local SQLite CLI supplied on PATH for actual database tests.
- `npm run lint`: passed, 0 errors and 6 existing warnings.
- Separate `npm run build`: passed.
- `git diff --check` and tracked source conflict-marker scan: passed.

All provider HTTP in these tests is intercepted by the fake provider. No real Google Calendar or Zoom operations were performed; Zoom Import is unchanged.

## Outstanding staging evidence — BLOCKED

To resolve the screenshot incident, obtain the Class ID, exact Regular/Replacement IDs and effective teacher ID; Google connection presence and reconnect state (no credentials required); relevant `lesson_calendar_links` sync status/error code; lifecycle/deferred reconciliation logs around Remove/Restore; and the deployed version's source SHA. Then verify the exact original event reappears, future Regular events reappear after Restore, failed sync is visible/retryable, and repeated retry creates no duplicate events.

Real staging database/provider behavior and browser interaction were not validated in this task. No merge or deployment is authorized or performed.
