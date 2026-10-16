# Zoom meeting duplication investigation

Base: `a8fc11250f2684faf424add7a29322f8ce95c261`, successfully fetched from `origin/main` before creating independent branch `repair/zoom-duplicate-meetings`. All provider evidence below is from synthetic local fixtures, not staging or production.

## Requirements and existing fixes

Read the BrightPath [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8), [QA Evidence Register](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25), [Development Progress](https://app.notion.com/p/3ea8e92e6ba781d7a676cde56e26d57c), and workflow records. The 16 October QA entry explicitly identifies the official Zoom Meetings list as the reported surface, and leaves distinct provider identities unverified. The 13 October recovery decision requires a fresh, verified meeting for eligible exact Regular recovery; it supersedes earlier manual-rebooking rules.

Reviewed the current add/import/edit/retry paths, Zoom Schedule booking and link resolution, slot reconciliation, Replacement cancellation receipt, occurrence cancellation receipts, restore operation CAS/marker reconciliation, and mapping publication. Main already contains automatic Replacement-to-original recovery, native PostgreSQL DATE/TIME publication fixes, exact recovery generation retries, and cancelled-history display fixes. Those implementations are retained.

## Bug A — reported Replacement cancellation duplicates: UNCONFIRMED

No duplicate recovery POST or obsolete confirmed-cancelled Replacement resource was reproduced. Current cancellation records an account-qualified exact target in `ZOOM_REPLACEMENT_CANCEL`, uses a CAS before DELETE, and confirms uncertain deletion using authoritative provider absence. Recovery uses the exact linked original and `ZOOM_RESTORE_PROVIDER`: READY → CREATING → CREATED → VERIFIED. An uncertain POST reconciles its saved marker rather than issuing a second POST; verified provider work is retained across failed local activation.

Existing 19 cancellation/recovery behavior cases pass. Eight additional cases cover Created/Imported sources, both original accounts, concurrent requests and lost CREATE/DELETE responses. The Replacement deliberately has the same numeric ID as the original series on the other account. Each case observes exactly:

- One DELETE of the Replacement on its own account; that resource is absent afterwards.
- One fresh POST on the original's exact account and host; its new meeting is verified and retained.
- CONFIRMED cancellation and VERIFIED recovery receipts, stable original/replacement linkage, CANCELLED Replacement history, and preserved sibling/Attendance records.

The existing recurring series is retained. Its presence alongside the approved fresh one-off is not evidence of a second recovery POST. Without the reported entries' account-qualified IDs, types, occurrence dates, and provider/receipt traces, the real report cannot be classified as A (same recurring ID listed twice), B (different IDs), C (legitimate series plus fresh one-off), or D (unintended BrightPath creation). The new import pointer readers support the existing recovery rules; no new Bug A lifecycle behavior is introduced.

## Bug B — confirmed local cause and repair

The baseline imports a multi-day recurring source into one Class with several stable Weekly Slots but links only `importedSlot`, the first matching slot. Other slot-provider rows retain `slot:<slotId>` placeholders and DISABLED status. The initial import uses name-only sync and makes zero POSTs. Later retry/reconciliation sees a sibling with no `zoom_class_mappings` row and calls `createZoomMeeting`.

Baseline reproduction uses the actual route, database constraints, reconciliation service and Zoom SDK with an HTTP mock that returns valid recurring dates:

| Stage | Account-qualified resources | Provider POSTs |
| --- | --- | --- |
| Import saved | `ZOOM_ACCOUNT_2:9191` (existing two-day series) | 0 |
| Retry Zoom Setup | `ZOOM_ACCOUNT_2:9191` and newly created `ZOOM_ACCOUNT_2:7001` | 1 |

The new meeting verifies successfully and remains active. This proves D for this local reproduction, independently of titles or UI cards. It does not prove that this was the exact sequence in the user's real account.

The repair:

1. GET-verifies the exact source account, numeric meeting ID, host and recurring schedule before committing import mappings. All active source-account Zoom slots must match that source's supported weekdays/time. Import never POSTs a meeting.
2. Saves every imported member and an exact `ZOOM_CLASS_IMPORT` receipt in the existing Class transaction. `zoom_class_mappings` remains one ownership row per account-qualified resource. The existing slot-provider external-reference unique index is retained: the representative uses the numeric ID, siblings use `zoom-series:<meetingId>:slot:<stableSlotId>`. These are explicit member references, not extra Zoom meeting IDs. No schema migration is needed.
3. Resolves these references with exact Class/account/meeting/slot constraints for bootstrap, meeting links, Replacement eligibility, occurrence cancellation and Archive/Restore guards. User-facing projections continue returning the real numeric ID.
4. Reconciles a proven shared resource once. Name-only changes preserve recurrence. Shared schedule changes PATCH the same resource with the complete member weekday set and verify identity, host, topic, time, duration and expected dates. An incompatible split into different times remains failed/retryable; it cannot silently create additional resources.
5. Prevents imported members with missing linkage from falling into creation. Pre-receipt imports with recognizable deterministic mutation IDs fail closed. For older arbitrary IDs, an exact Class-owned multi-day parent makes unmapped membership ambiguous, so reconciliation stops rather than guessing identity or POSTing. It does not auto-adopt, merge or delete old resources.
6. Retains creation and exact retirement for genuinely independent slots. A new independent slot on another account can create its own meeting; same titles or same meeting digits on different accounts do not establish shared identity. Removing a shared representative reanchors ownership to its active sibling instead of deleting the shared meeting.

Previously created real duplicates and older missing mappings are not cleaned up by this repair. Their exact identity and provenance must be reviewed separately.

## Changed files

Production:

- `app/api/app/route.ts`: verified atomic import member writes and numeric provider projection.
- `lib/zoom-class-sync.ts`: source inspection, shared-resource reconciliation, missing-link guards, exact member lookup and existing restore guard compatibility.
- `app/api/zoom-schedule/route.ts`: exact shared-member eligibility and meeting link lookup.

Tests:

- New `tests/zoom-import-duplicate-provider.test.mjs` and `tests/zoom-duplicate-cancel-evidence.test.mjs` check real simulated HTTP calls/resources and durable receipts.
- `tests/support/zoom-repair-runtime.mjs` supplies valid recurring occurrences and loss after an applied PATCH; `tests/support/zoom-restore-runtime.mjs` links the actual import normalization dependencies.
- `tests/zoom-access-name-replacement-runtime.test.mjs` supplies authoritative provider schedules matching its reviewed import fixtures.
- `tests/staging-zoom-slot-regressions.test.mjs` checks the shared-resource retirement guard.
- `tests/zoom-replacement-components-runtime.test.mjs` freezes one existing scenario's clock on Monday. Untouched main reproduced its Friday failure: a +3-day source crosses the visible calendar week and its later button lookup fails. The fixed clock passes on untouched main and repair code; UI behavior is unchanged.

## Validation

Final verification: focused **110/110 PASS**; full `npm test` **1,758/1,758 PASS**, zero failures/cancellations/skips; production build **PASS** (also executed by `npm test`); lint **zero errors/two unchanged existing warnings**; `git diff --check` and conflict-marker scan **PASS**. All fixtures are local SQLite/PGlite or mocked provider responses. No remote database, migration, Zoom/Google mutation, merge or deployment was performed.

Commands:

```sh
node --test tests/zoom-import-duplicate-provider.test.mjs tests/zoom-duplicate-cancel-evidence.test.mjs tests/zoom-access-name-replacement-runtime.test.mjs tests/zoom-replacement-components-runtime.test.mjs tests/staging-zoom-slot-regressions.test.mjs tests/zoom-import-with-edit-code.test.mjs tests/zoom-import-create-class-review.test.mjs tests/zoom-class-provider-lifecycle.test.mjs tests/zoom-two-account-identity.test.mjs tests/zoom-two-account-phase2-phase3.test.mjs tests/zoom-ux-cleanup.test.mjs
PATH="$PWD/work/test-bin:$PATH" npm test
npm run lint -- --ignore-pattern work
git diff --check
# Conflict markers scanned in tracked source and proposed files.
```

The PATH addition supplies the genuine Debian SQLite CLI locally under ignored `work/`; it does not wrap Node for the final suite. Test commands need sandbox local networking for Node child-test transport and the existing native workerd test. The restricted-network preliminary run's per-file-only summaries are not counted as assertion coverage. A preliminary full run caught stale source assertions, a new fixture missing its Subject, and the pre-existing clock issue; these were corrected before final verification. Scratch copies of baseline source are excluded from lint.

## Remaining real Zoom QA — not performed

After review and explicit release authorization, use identified safe QA resources:

- For each reported row, privately compare exact Zoom account + meeting ID, host, meeting type and occurrence ID/date. Equal titles are insufficient; equal digits on different accounts are different resources. Repeated rows of one recurring ID are not additional POSTs.
- Correlate the deployed SHA, Class ID, stable slot ID, original and Replacement lesson IDs, booking mutation ID, cancellation operation ID/phase, recovery operation ID/marker/phase, provider request timestamps/statuses and saved mappings. Capture original date separately from Replacement date.
- Cancel an eligible exact Replacement: verify the Replacement is absent on its exact account, its history stays CANCELLED, and exactly one new verified meeting belongs to the linked Regular on its saved account/host. Check the original recurring series and any remaining occurrence separately; do not delete an entire series to reduce list rows.
- Recheck repeated/concurrent clicks, lost response and refresh on Created/Imported Classes and both accounts. Determine whether any observed pair is expected series + one-off or an unintended resource.
- Import a genuine multi-weekday series, then Edit name/schedule and Retry Zoom Setup. Verify one account-qualified shared resource, all member links, no new POSTs, and no orphan. Confirm genuinely independent slot meetings remain distinct.
- Check Calendar, enrolment, Attendance/history/notes, sibling slots and affected page refresh. Verify existing Archive/Restore still follows its approved fresh-resource policy.
- Inspect old incomplete imports read-only before proposing any mapping correction or real resource cleanup. Fail-closed legacy ambiguity is not a successful migration or completed repair of historical provider data.

Do not merge, deploy or release this Draft without user approval. Local passes do not establish staging/provider QA success.
