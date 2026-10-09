# Preserved Zoom series: Archive → Restore investigation

Base: latest fetched `origin/main`, `b1352a9` (PR #186 merged). Branch: `repair/zoom-preserved-series-restore`.

## Finding — automatic occurrence recovery is BLOCKED

PR #186 preserves recurring series and removes future occurrences. The existing Class Restore still invokes the general schedule reconciler, which PATCHes the original Class/Slot start date and recurrence. It does not invoke an individual deleted-occurrence recovery operation or prove historical preservation. The legacy path also activates Class before its Zoom projection completes and can fall back to creating a new meeting on 404/3001.

Baseline code executed against local SQLite and a fake provider confirmed:

- Single/multi-slot Restore sends series PATCH with a past start date (`2026-08-30`) after Archive. A provider returning 204 without reviving deleted occurrences leaves verification FAILED and Class ARCHIVED.
- Legacy Restore with the original meeting missing attempts the meeting creation fallback. The fake blocks creation; the endpoint nevertheless returns HTTP 200, Zoom FAILED, and Class ACTIVE.

These are mock/code findings. They do not establish actual Zoom account behavior.

## API evidence and limits

Checked on 2026-10-09:

- [Current Zoom Meetings documentation](https://developers.zoom.us/docs/api/meetings/): recurring meeting updates require future start time; a past start date is ignored for recurring updates. Series PATCH is not a documented history-preserving recovery contract.
- [Official Meetings OpenAPI](https://developers.zoom.us/api-hub/meetings/methods/endpoints.json): `PUT /meetings/{meetingId}/status` provides meeting-level `recover`, with a meeting ID path parameter and action body. It has no occurrence selector/recovery contract for a preserved series. No undocumented query/body fields are used.
- [Zoom staff forum response, December 2021](https://devforum.zoom.us/t/create-meeting-settings-approval-type-always-2/3001?page=2): individual deleted-occurrence restoration was not available through the API. This dated statement corroborates the gap, rather than proving all current account capabilities.

Automatic recovery on the same series, including preservation of historical occurrences, therefore remains **BLOCKED** without a supported provider contract and authorized verification. A fake that revives occurrences merely because PATCH returns 204 would invent that contract.

## Repair within the authorized boundary

Class Restore now verifies original series with provider reads instead of invoking general series rewriting/recreation. Both V2 Slots and the legacy single-series path require the existing account + meeting + host mapping. Missing, ambiguous, changed or mismatched identity blocks Restore; no replacement series is created and no series is retired.

If future occurrences are missing/deleted, return HTTP 409 `ZOOM_RESTORE_BLOCKED` with per-mapping reason/identity. Token/read/local persistence failures return HTTP 502 `ZOOM_RESTORE_INCOMPLETE`. An archived Class remains archived, and materialization/Calendar work does not start. A failed repeat Restore of an already-active Class accurately preserves/reports ACTIVE.

If an owner/support recovery has already restored the original provider occurrences, verification checks the current eight-occurrence scheduling window, exact Malaysia start times/durations, recurrence metadata, and absence of future deleted tombstones. Class can then resume through its existing materialization/deferred Calendar flow. This read-only verification does not reconstruct the original full provider horizon or prove external recovery preserved past data; BrightPath itself performs no provider mutation.

Confirmed mappings keep their IDs/account/meeting/host. Stale local missing/disabled flags can be repaired after verification. Only the confirmed mapping's Archive cleanup receipt is invalidated, retaining audit evidence; failed mappings retain receipts. Retries re-read all desired Slots, and repeated Restore cannot duplicate provider resources. A fresh Archive after successful Restore therefore cleans recovered future occurrences again rather than trusting stale receipts.

Zoom Import, ordinary creation/edit reconciliation, and Archive occurrence-only cleanup are unchanged.

## Tests and checks

- 12 new fake-provider behavioral tests: legacy/single/multi-slot Archive → blocked Restore; externally recovered original occurrences → success; repeat Restore; partial provider failure/retry; partial external recovery; missing original series; invalid/ambiguous/changed mapping; same meeting ID across accounts; deleted tombstones, wrong time/duration/meeting/host; stale missing/disabled flags; and fresh Archive after Restore.
- Fake owner recovery explicitly models an external precondition. It does not simulate an unsupported BrightPath API recovery operation.
- Focused tests: 96 passed, zero failures/skips.
- Full `npm test`, including build: 843 passed, zero failures/skips; local SQLite CLI on PATH.
- `npm run lint`: zero errors, 6 existing warnings.
- Separate `npm run build`, `git diff --check`, conflict scan: passed.

No real Zoom/Google Calendar operations, merge or deployment were performed. Actual provider recovery, historical-data preservation by that external recovery, and browser/staging integration remain unverified.

## Options requiring a separate decision

1. Ask the account owner/Zoom Support whether these deleted occurrences can be recovered on the original series. If supported, recover them externally under separate authorization, then retry BrightPath's read-only Restore verification.
2. Obtain a supported API contract for same-series, future-only recovery, including historical preservation; validate with an explicitly authorized isolated provider scenario before implementing it. The current task does not perform that provider experiment.
3. If original-series recovery is impossible, consider a new series only with explicit approval for the changed meeting/link/mapping identity. This repair does not choose or implement that fallback.

Useful evidence for the separate verification: account key, original meeting/host ID, Slot ID, before/after occurrence IDs/times/status/durations, historical snapshot/instance records, and the provider's supported recovery operation and error/status contract. No credentials or meeting passwords should be included.
