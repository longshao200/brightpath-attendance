# Zoom Archive account cleanup repair

Base: latest fetched `origin/main`, `1fe3b57` (includes the supplied `acba09073e3fa61674920ad730362e8b75099e31`). Branch: `repair/zoom-account2-archive-cleanup`.

## Investigation and confirmed gaps

Existing Archive selects all LINKED Class mappings, preserving account + meeting identity. It processes mappings independently, records completed cleanup, and returns `ZOOM_ARCHIVE_INCOMPLETE` before changing Class status if any mapping fails. Repeating Archive already skips persisted successful mappings.

A baseline mock reproduction with Account 1 success and two Account 2 failures returned FAILED with two failures; retry invoked only those two Account 2 mappings. This is existing correct behavior, not an inferred screenshot cause. Baseline confirmed that unknown account keys select Account 2 credentials, and that Archive calls meeting-level DELETE, removing an entire recurring series. Database account constraints normally prevent the invalid-key case; there is no evidence it caused the screenshot.

The screenshot's actual Account 2 failure cause is **BLOCKED**: it lacks meeting IDs and provider HTTP status/code. Existing provider-code 3001 confirmation already handles absent meetings; the screenshot does not establish whether either meeting was absent, inaccessible, mis-mapped, or rejected by the provider.

## Changes

- Reject unknown account keys rather than falling back to Account 2. Reject missing, malformed or unsafe meeting IDs before provider calls; missing identity no longer silently skips a LINKED mapping.
- As explicitly confirmed by the user, Archive deletes only future fixed-time occurrences, never the recurring series. Past occurrences and mapping identities remain intact. Unsupported or malformed occurrence payloads fail closed.
- Before occurrence deletion, require the provider's meeting and host identity to match the stored mapping.
- Confirm ambiguous occurrence deletion by rereading the same account/meeting; a still-present target remains a failure. Verify no future occurrences remain before completing the mapping.
- Store per-mapping completion receipts in existing `audit_logs` without falsely marking the preserved series `PROVIDER_MISSING`. Mapping retries skip completed resources before token acquisition. Within a failed mapping, rereading the provider naturally excludes occurrences already deleted.
- Invalidate receipts before schedule reconciliation (including existing Restore paths), retaining their audit records. No schema migration or parallel restore workflow is introduced.
- Only exact meeting GET failure with provider code 3001 establishes meeting absence. Generic HTTP 404 is insufficient. Confirmation also covers ambiguous errors whose provider mutation may have committed.
- API failure diagnostics now include account, Slot, meeting ID, HTTP status/provider code when available, safe error name and allowlisted local failure reason. Structured logs distinguish token acquisition, meeting reads and occurrence deletion; no credentials or raw provider payloads are logged.

The Class stays ACTIVE on provider failure or failure persisting a cleanup receipt. The existing Archive gate and Calendar behavior remain unchanged. Permanent Delete retains its separate existing meeting cleanup path. Zoom Import workflow is unchanged.

## Validation

- Focused tests: 87 passed, zero failures/skips.
- Complete `npm test` (including build): 831 passed, zero failures/skips; actual local SQLite tests run with the SQLite CLI on PATH.
- `npm run lint`: zero errors, 6 existing warnings.
- Separate `npm run build`, `git diff --check`, and conflict-marker scan: passed.
- Fake-provider tests cover identical meeting IDs across Account 1/2; Account 2's two mappings with partial success; retry only failed mappings and remaining occurrences; confirmed absence versus generic 404; timeout after committed deletion; invalid account/meeting/host identity; unsupported/malformed provider payload; preserved past occurrences/series/mappings; and failed receipt persistence with safe retry.

All provider interaction in these reproductions is mocked. No real Zoom or Google Calendar requests, merge, or deployment were performed.

## Minimum staging evidence — BLOCKED

For each of the two failed resources collect:

1. UTC timestamp and request/trace ID (if available), deployed source SHA, Class ID, Class Slot ID (or legacy), mapped provider account key and Zoom meeting ID.
2. Request operation/phase (`token`, `read_meeting`, `delete_occurrence`), occurrence ID when relevant, HTTP status, numeric Zoom provider code; for non-HTTP failures, safe error name and local cleanup error code.
3. The corresponding `zoom_class_cleanup_failed` and `zoom_class_provider_request/response` records, returned `zoomCleanup.failures`, mapping reconciliation state, and successful cleanup receipt/attempt information.

Do not collect access tokens, client secrets, meeting passwords or raw sensitive provider responses. These fields establish whether the failure is configuration/authentication, provider rejection, identity mismatch, ambiguous deletion or receipt persistence, and whether retry targeted only failed mappings.

Real staging permissions, provider behavior, Archive performance across a full occurrence window, and future occurrence recreation on Restore of a preserved series remain unverified. Resolve them in an explicitly authorized staging verification; this task does not operate real meetings.
