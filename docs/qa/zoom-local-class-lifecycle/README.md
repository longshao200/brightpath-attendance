# Local Class lifecycle with preserved Zoom resources

Approved implementation contract, 2026-11-15 (Malaysia time). Base: `cb68d5df661302163501c83f287173092c4ceecc`. Branch: `feature/zoom-local-class-lifecycle`.

## Behavior

- Archive updates local Class visibility and retains ordinary Restore. It does not contact Zoom or change recurring schedules, bookings, provider receipts or mappings.
- Permanent Remove keeps the existing V3 inaccessible Class/history anchor, removes enrolments and retains Main Admin Recovery eligibility. It preserves Zoom series mappings, Weekly Slot mappings, booking identities and restored-resource receipts. Google Calendar cleanup remains in place.
- Class Restore preserves the upstream Weekly Slot End Date behavior: ended Regular slots restore locally without contacting Zoom. For eligible active slots it reads the original Account + Meeting ID, checks identity and recurring slot schedules, verifies saved occurrence-owned resources where applicable, then guards local activation against concurrent identity/schedule changes. It never creates, renames, patches, cancels or deletes a Zoom resource. Missing required resources, permission failures and transport failures leave the Class archived with verification feedback. Generic HTTP 404 is not treated as confirmed provider absence.
- Archived Classes continue to reserve provider identity. A permanently removed Class does not prevent re-import: its retained mapping is presented as available and atomically transferred only when the new Class import commits. Original slot identities and references remain on the old history anchor; its complete former association is also retained in the Recovery snapshot.
- The first slot of a re-import uses the existing slot-scoped `zoom-series:{meetingId}:slot:{slotId}` reference format to avoid colliding with retained slot references. Ordinary imports keep their prior reference format.
- The mapping transfer uses the existing Account + Meeting ID unique constraint and a conditional upsert. A local transaction guard rolls back a losing import; it cannot publish an unassociated duplicate Class. Recovery claims the same identities before changing its snapshot state, and cannot reclaim a transferred meeting. Re-import is blocked during Recovery.
- Retained pending booking requests cannot be approved, rejected or cancelled through removed Classes. Active-Class booking and independently authorized lesson/provider workflows keep their existing behavior.

This supersedes older Class Archive cleanup and fresh-Class-Restore documentation. It does not change occurrence-level cancellation or occurrence-level Restore policies.

## Source and data scope

Changed application paths: `app/api/app/route.ts`, `app/api/zoom-import/route.ts`, `app/api/zoom-schedule/route.ts`, `app/page.tsx`, `lib/zoom-class-sync.ts`, `lib/zoom-import.mjs`, `lib/recovery.ts`.

No schema changes, migrations or new tables. Existing Class/Weekly Slot parents are retained; their foreign keys therefore do not cascade. The new snapshot fields are additive JSON evidence: `zoomMappings`, `zoomBookings`, `zoomRestoreReceipts`. Existing snapshots remain readable. Newly inserted fallback slot mappings still report that reconciliation is needed; retained original mappings are not replaced with placeholders.

The principal Zoom mapping table does not have UUID, join URL or full recurrence columns. All existing provider metadata remains where it is currently stored, including URLs/input metadata in restore receipts. This change does not claim to add a complete provider metadata backup.

Protected invariants: Class Model V2, stable Weekly Slot IDs and assignments, original Attendance/session/lesson/history relationships and notes, server permissions, Google Calendar ownership/cleanup/restore, existing local lifecycle outcome reconciliation and UI refresh.

## Validation evidence

Validation is entirely local, using synthetic records, mocked Zoom calls and disposable SQLite/PGlite databases. It is not deployed or real provider QA.

Results on the reconciled main base: focused **68/68 PASS**; full **2,576 PASS, zero failures, one existing Windows-only skip**; standalone build PASS; lint zero errors/two existing warnings; diff checks and conflict scan PASS. Supplemental TypeScript checking reports the same 41 diagnostic headlines as the exact baseline, with none added. CI inventory verifies all **256 files** exactly once; CI guard tests **16/16 PASS**. A complete measured control reproduced the full-suite result before regenerating `scripts/ci/test-shards.json` and `scripts/ci/test-expectations.json`; the exact approved skip is unchanged and count changes are confined to intentionally revised/new tests. See `validation.json`. Focused coverage includes:

- Zoom-created/imported Archive and Permanent Remove, multiple slots and both accounts (including identical numeric Meeting IDs).
- Preserved recurring schedules, derived booking identities, restore receipts, enrolments/history rules and zero Zoom calls during removal.
- Original-meeting Class Restore, shared-series reads, missing resources/overrides, changed host/recurrence/schedule, authentication/timeout failures and local rollback/retry.
- Archive duplicate protection versus Permanent Remove re-import, new Class identity, idempotent retries, real unique constraints, preserved old slots, Recovery before re-import, Recovery refusal after transfer, and an import losing to a Recovery claim.
- Existing Google cleanup failure/status feedback and historical Attendance graph recovery.
- Upstream End Date preservation, provider-free Restore of ended slots, End Date changes during verification, and the existing read-only Zoom series-expiry inspection.
- Unrelated lesson/provider workflow regression coverage in the full suite.

Main advanced during this task with PR #333 (Weekly Slot End Date and recurrence-expiry inspection). The feature branch was reconciled with that implementation; no upstream schema, migration, provider API or lesson-lifecycle changes were removed. The current PR adds no migrations.

The environment initially lacked the SQLite CLI required by a repository migration test. A Debian SQLite 3.46.1 CLI was extracted under `/tmp/zoom-sqlite`; validation adds its `usr/bin` to PATH without changing repository dependencies or system packages.

## Staging acceptance gate — NOT RUN

Applicable planning families: CLS, REC, ZM, CAL, LES, TIM, RF, HIS, RPT and QR; linked cases include CLS-02/03/04/05, ZM-08, CAL-03, TIM-01, RF-01/04, HIS-03, RPT-03 and QR-01. These labels are coverage references, not staging PASS claims.

After separately authorized staging deployment, record deployed SHA, MYT timestamp, actor, exact Class/slot/account/meeting identity and before/after evidence:

1. Archive Zoom-created and imported Classes on each account, including shared recurring series and several slots. Confirm local disappearance and untouched provider meetings/recurrences.
2. Restore the same Class. Confirm the original Account + Meeting ID, no new meetings and unchanged attendance/history.
3. Verify ended-slot Restore makes no provider request and retains End Date. Exercise a safely prepared active-slot missing-provider fixture. Confirm a truthful error and no recreation; distinguish authorization/outage from resource absence.
4. Permanently Remove active and archived Classes. Confirm ordinary Restore is blocked, history retained, old booking actions unavailable and Zoom untouched.
5. Re-import the same account/meeting as a new Class with new slots. Confirm no duplicate provider meeting, correct slot ownership, independent account identity, retry safety and original history intact.
6. Check Main Admin Recovery before and after identity transfer. It must never steal the re-imported association.
7. Verify non-Zoom local lifecycle, Google Calendar cleanup/restore, timetable/Class Detail/Attendance/Reports projections and peer refresh.
8. Inspect server/network evidence for zero Zoom resource writes during Archive, Permanent Remove and Class Restore. Read-only verification/OAuth is separate from meeting writes.

No merge, deployment, live database migration, production change or real provider mutation is authorized by this evidence record.

## Limits

Previously archived Classes may already have lost provider occurrences under the former behavior. This implementation does not repair or recreate them. Missing/incompatible provider state can block Restore. Re-importing a released meeting prevents Recovery from reclaiming its former Class association. Provider data can change independently after verification; no local transaction can lock external Zoom state.
