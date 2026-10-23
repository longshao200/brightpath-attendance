# 8817 independent re-import: code prerequisite and proposed data release

Verified/fetched main: `3e538b54374e4ffc20677c1ea912d332e285749a` (merged PR #294).
Branch: `repair/zoom-8817-reimport-id`. No staging writes or real Zoom requests.

## Confirmed blockers

Account `ZOOM_ACCOUNT_1`, meeting `86458348817` has a LINKED legacy row with NULL slot pointing to retained archived Class `3da74a4e-0659-49ec-aa3e-289ee668f0b8`. Its current V2 slot `0c0fd887-bab7-498d-adeb-4fce77e9c855` and provider pointer belong to meeting `81377615375`. Thus the 8817 association is stale as current operational ownership, although the Class's original import note and archive receipt are genuine historical evidence and must remain.

A local PostgreSQL test of a one-row release exposed a second, independent blocker: `zoomImportMutationId('ZOOM_ACCOUNT_1','86458348817')` equals that same retained Class ID. After removing the stale mapping, main treats the new Import as a retry against the archived Class and fails access checks. Renaming/deleting that historical Class would violate the preservation requirement.

## Minimal source change

Import preview checks whether the candidate's default deterministic Class ID is occupied. Only an UNLINKED candidate with such a collision receives a fresh `importMutationId`; normal prefill carries this ID into the existing reviewed draft. That draft remains stable for retries. Unoccupied default IDs remain deterministic. Existing exact account + meeting uniqueness still prevents duplicate ownership across reviews. No Class/slot creation restrictions, lifecycle changes, migrations, or provider creation are added.

## Read-only staging evidence

- Exactly two LINKED rows in the retained Class: 8817 legacy and valid-slot 5375.
- No exact/shared-series Weekly Slot pointer to Account 1 / 8817, including unknown-account pointers.
- No Booking pointing to 8817, including unknown-account references. The retained Class has 11 Bookings for other/unspecified identities; none are modified.
- No inbound foreign keys to `zoom_class_mappings` and no non-internal triggers on it.
- No recovery snapshot JSON containing 8817; no `ZOOM_RESTORE_PROVIDER` receipt referencing 8817. The archive cleanup receipt remains historical evidence.
- Retained Class has 27 lessons: 16 cancelled legacy/no-slot, 3 completed valid-slot, 8 active valid-slot; 3 Attendance Sessions, 2 nonempty notes, 0 Attendance Records and 0 Calendar links. No history rows are modified.
- Restore receipt for `88367933509` references old 5375 and remains CREATED. It is outside this correction and must not be reset or cleaned up.

Database evidence is confirmed. Live Zoom existence/upcoming recurrence/host ownership was not verified: no Zoom/browser connector is available. A read-only Account 1 GET must confirm 8817 still exists and is a supported Import candidate before any release. If absent, stop; this task does not authorize creating a meeting.

## Exact proposed data action — NOT EXECUTED

Remove only the row keyed by `(ZOOM_ACCOUNT_1,86458348817)` in `brightpath.zoom_class_mappings`, matching its complete captured before-image, retained Class ID, NULL slot and LINKED disposition. Do not mark IGNORED, clear only class_id (which violates the LINKED check), alter the old Class ID, or touch 5375.

The reviewed scripts and full before-image are local approval artifacts under `/workspace/brightpath-8817-proposal/`, outside application migrations. They use one transaction, short timeouts/locks and preconditions that reject changed Class/5375/slot/pointer state or new dependencies. The release contains one DELETE and affects one existing row. Its default ending is ROLLBACK. No audit/history/Booking/provider resource is removed. Save the before-image in durable approved storage before a future committed release.

Rollback before re-import inserts the complete original row, including original timestamps. It refuses if 8817 has already been reclaimed or imported or new dependencies exist. After a successful re-import, do not overwrite the new owner or delete the new Class; any further reversal needs a separately reviewed plan.

The earlier PR #294 IGNORED-only proposal does not satisfy this goal and is superseded by this exact-row release proposal.

## Validation and staging handoff

Local native PostgreSQL tests execute the actual release/rollback scripts against a synthetic copy of the captured mapping rows. They verify default rollback, exact before-image restoration, dependency rejection, independent Class creation/retry after release, preservation of 5375/history, zero simulated provider POST/DELETE and refusal to overwrite a new owner. Repository regressions cover SQLite and PostgreSQL plus unchanged deterministic IDs for unoccupied candidates. Final local results: 78/78 focused repository tests PASS, 3/3 native PostgreSQL SQL/rollback tests PASS, full `npm test` 2219/2219 PASS (zero skips/failures, including `npm run build`), lint PASS with zero errors/two existing warnings, diff/conflict scan PASS. PR CI and real staging/provider QA are separate.

Before real staging QA: approve/review the code and CI, then separately authorize merge/deployment (not performed here); confirm the deployed SHA; verify Account 1 / 8817 read-only with Zoom; re-run read-only dependency queries; separately approve the precise database release. Only then may the approved script be committed instead of its default rollback.

After release: Import must show 8817 UNLINKED with a draft mutation ID different from the retained Class ID; 5375 must remain correctly linked. A real Import Save is another database write and must be included in separate QA approval. Verify the new 8817 Class uses the existing meeting, retains exactly one ownership row, and repeated Save does not duplicate it. Verify 5375's original Class ID, slot, pointer, all historical rows and Zoom resources are unchanged. Record role, Malaysia timestamp, deployed SHA and provider evidence. No live FIXED/QA PASS claim before this succeeds.
