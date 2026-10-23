# Legacy mapping and week-boundary repair

Baseline: `73a097bd4279b3bae0a1bea7e78b181a22ac7d1c` (fetched origin/main, PR #293 merged).
Branch: `repair/zoom-legacy-mapping-ci`.

## Evidence and scope

On 2026-10-23, connected Supabase project `xuudylagbzxigkovxdpd`, schema `brightpath`, was queried only inside `BEGIN READ ONLY` transactions. No provider requests were made against real Zoom. Queries confirmed:

- Class `3da74a4e-0659-49ec-aa3e-289ee668f0b8` remains ARCHIVED.
- Account 1 meeting `86458348817` is LINKED with NULL slot, created October 4.
- Account 1 meeting `81377615375` is LINKED to slot `0c0fd887-bab7-498d-adeb-4fce77e9c855`, created October 7; its slot pointer agrees.
- There are zero slot-pointer or booking references to old meeting `86458348817` (including shared-series pointers).
- Both identities received archive cleanup receipts on October 22. Archive deliberately processes all owned linked resources; do not globally discard NULL-slot rows from lifecycle operations.
- Restore receipt `zoom-restored-series:3da74a4e-0659-49ec-aa3e-289ee668f0b8:0c0fd887-bab7-498d-adeb-4fce77e9c855:cycle:07541aa7-c059-4e40-96c0-4c95f9d84210` is CREATED for `88367933509`, old ID `81377615375`, operation `a5b40704-76b4-4f3c-b678-90b769a2038f`. No VERIFIED receipt or restore commit exists in the queried Class audit history. The Class and old mappings remain unpublished.

### Confirmed source defects

Import GET indexes mappings by account + meeting ID and projects their saved Class IDs. The two links are stored data, not a name-key collision. Different IDs already remain separate candidates. PR #293 removed a separate same-name create blocker.

Edit Class's explicit legacy-to-V2 conversion requires a marked original slot, one linked mapping, and no existing Weekly Slots. Its mapping update shares the Class relationship batch. It must not guess a slot for existing residue or legitimate multi-meeting Classes.

Reconciliation previously loaded only non-NULL-slot ownership. When a legacy conversion did not transfer ownership, an unmapped V2 slot with a placeholder pointer and an arbitrary pre-receipt Class ID could therefore reach a new provider POST while the original legacy mapping remained LINKED. The repair blocks that creation path if unresolved linked NULL-slot ownership exists. Existing exact V2 mappings and shared-series members keep their paths. No automatic adoption, cleanup, provider call or data correction is introduced.

The two new NULL-slot regression cases were also run against a temporary detached worktree at the verified baseline. Both failed as expected: baseline reconciliation issued a synthetic provider POST (201), created a second resource and reported MATCHED. The repaired branch passes both with no POST/DELETE and unchanged identities. This used only local fixtures, not real provider resources.

The historical October 7 request/code version that produced this particular residue is not available in Class audit records, so its exact origin remains unconfirmed. The reproducible source gap is closed; existing residue is deliberately not repaired automatically.

### Restore blocker

CREATED is saved immediately after POST and before GET verification, verification checks, target guard and VERIFIED persistence. Failure/interruption anywhere in that interval leaves this state. Database evidence alone cannot identify the precise provider response or interrupted step. The exact error is UNCONFIRMED. Existing receipt retry logic reuses its meeting ID; do not clear the receipt, manually activate the Class or invoke another creation. Restore behavior is unchanged. Provider GET evidence and application logs for October 22 14:46 UTC are needed before proposing any lifecycle change.

### CI failure

Reproduced current-main failure at `tests/zoom-replacement-components-runtime.test.mjs:100`: undefined booking button, then `.props`. The fixture date is today +3 (Sunday adjusted to Saturday); the component's initial visible week comes from today. On Friday October 23, the fixture is Monday October 26, outside that week. Pin only this test to Monday October 12, matching the existing nearby test convention. No Replacement or Schedule business logic changes.

## Validation and staging handoff

Focused: 43/43 PASS (duplicate import/provider runtime, replacement component runtime, staging slot contracts), including new SQLite/PostgreSQL NULL-slot regressions and same-title independent Import candidates. Locked dependencies installed with npm ci. Full `npm test`: 2210/2210 PASS (including its `npm run build` step). Lint: PASS with zero errors and two existing unused-variable warnings. Diff check and repository conflict-marker scan: PASS. CI status is recorded separately in the PR. The first full attempts were stopped after finalizing the added test and diagnosing the missing SQLite CLI; the complete final run used an official SQLite CLI extracted under `/tmp`, with no repository/system source changes.

Direct impact: Zoom slot reconciliation's missing ownership path only; test clock only. Conditional provider effects: prevents ambiguous duplicate POSTs; legitimate mapped updates remain unchanged. Calendar, Attendance/history, permissions, stable slots and archive/restore logic are unchanged.

QA families: ZM/CLS/LES/RF. Relevant Edit cases: CLS-02/03/04/05, LES-02, TIM-01, RF-01/04, CAL-03, ZM-08, HIS-03, RPT-03, QR-01. This list is impact coverage, not staging PASS.

Real staging QA NOT RUN; deployment NOT RUN; production release NOT RUN. ChatGPT Work handoff after separately authorized staging deployment: record deployed SHA, MYT timestamp, real Main Admin/Teacher roles; verify exact legacy conversion never duplicates; valid independent multi-meeting and shared recurring slots still work; different IDs stay separate in Import; history and Google Calendar remain intact. Inspect the existing Restore meeting read-only before any write operation. No claim of FIXED until relevant CI and real staging QA pass.

`proposed-residue-review.sql` is an unexecuted, rollback-only review proposal. It marks only the specific stale row IGNORED, retaining the row and provider resource. This hides it from normal Import candidates; it does not make the old meeting freshly importable. Ownership/provider confirmation and separate approval are required. No recommendation to execute it yet.
