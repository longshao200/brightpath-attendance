# Exact Zoom Import ownership and deterministic week test

Baseline: `73a097bd4279b3bae0a1bea7e78b181a22ac7d1c` (latest origin/main fetched and verified; PR #293 merged).
Branch: `repair/zoom-legacy-mapping-ci`; existing Draft PR #294.

## Final scope

Import had two different notions of identity: candidate grouping correctly used Account + Meeting ID, but Class navigation and the duplicate-import error trusted any stored LINKED row as verified ownership. A legacy row could retain its Class association after V2 slots pointed to a different meeting, producing a false “Already used by BrightPath” and wrong “Open Class Detail”.

Import GET, imported-Class retry and imported-Class creation now share an exact ownership query:

- Each distinct Account + Meeting ID stays a separate candidate. Names and schedules never establish ownership.
- V2 ownership requires an exact same-account numeric or shared-series provider pointer in the mapped Class. A non-NULL representative slot must belong to that Class.
- A legacy Class with no V2 slots can retain its explicit legacy identity. No single-meeting restriction is imposed on legitimate Classes.
- An unverified LINKED row projects REVIEW_REQUIRED, no Class ID/name and no “Already used” or Class navigation. Its exact identity stays reserved, with a specific mapping-review conflict on direct Import POST; no duplicate ownership or automatic reassignment.
- Verified imported identity still returns its exact Class association and cannot receive another ownership mapping. Recurring multi-weekday imports retain one Class, multiple slots and one meeting ownership row.
- Ordinary Create Class, Add Slot and reconciliation are unchanged from baseline. The earlier class-wide NULL-slot guard has been removed completely. Rare residue does not impose a new creation restriction.

The week-boundary test fix remains: fixture today +3 can be next Monday while Schedule displays the current week. Pin only the failing component test's clock to Monday October 12. No Replacement/Schedule business logic change.

## Read-only staging investigation

Project `xuudylagbzxigkovxdpd`, schema `brightpath`, queried only with READ ONLY transactions. Reconfirmed October 23:

- Class `3da74a4e-0659-49ec-aa3e-289ee668f0b8` remains ARCHIVED.
- Account 1 `86458348817` is LINKED with NULL slot. It has no exact slot pointer in the Class (and earlier read-only checks found no slot or booking references).
- Account 1 `81377615375` is LINKED to slot `0c0fd887-bab7-498d-adeb-4fce77e9c855`; its account and provider pointer agree. It is a verified association.
- The exact exported ownership query was executed read-only against staging: 8817 returned `ownership_verified=0`, 5375 returned `ownership_verified=1`. This is database query evidence, not deployed UI/provider QA.
- The precise historical October 7 conversion request is unconfirmed. Current explicit Edit conversion atomically transfers a sole legacy mapping only for its marked original slot; no retrospective guessing or cleanup is introduced.
- Both identities have October 22 archive cleanup receipts. Archive intentionally considers all owned linked resources; lifecycle code is unchanged.
- Restore receipt `zoom-restored-series:3da74a4e-0659-49ec-aa3e-289ee668f0b8:0c0fd887-bab7-498d-adeb-4fce77e9c855:cycle:07541aa7-c059-4e40-96c0-4c95f9d84210` remains CREATED for `88367933509`, old meeting `81377615375`, operation `a5b40704-76b4-4f3c-b678-90b769a2038f`. No VERIFIED receipt or Class restore commit was found. Provider GET/application logs are needed to establish the precise post-creation failure. No receipt reset, manual activation or lifecycle change is proposed.

No staging data or provider resources have been changed. The new Import projection reports the disputed association honestly without removing the underlying row.

## Proposed correction, not executed

`proposed-residue-review.sql` remains an unexecuted, rollback-only proposal. After independent ownership/provider confirmation and separate authorization, it can review marking only the stale `86458348817` row IGNORED while clearing its Class association. It retains the row and provider resource, preserves the valid `81377615375` mapping and leaves the Class ARCHIVED. Before/after images, preconditions, locks and rollback are included.

IGNORED hides the old candidate; it does not authorize fresh import or repoint it to another Class. If independent import of that old resource is desired, its ownership release needs a separately reviewed correction with a durable before-image. Do not execute this script or change its ROLLBACK to COMMIT as part of this PR.

## Validation and handoff

Automated regressions cover successful ordinary Class creation and Add Slot despite residue (SQLite/PostgreSQL), distinct same-name/account-qualified imports creating independent Classes, duplicate exact-identity rejection, multi-weekday import/retries, exact Class/account/meeting pointer mismatches, explicit legacy conversion, and real component rendering of verified/review/new candidates. Final local validation: 108/108 focused checks PASS (86 Import/component/slot checks, 4 permission checks, 18 account contracts); full `npm test` 2216/2216 PASS, zero skips/failures, including `npm run build`; lint PASS with zero errors/two existing warnings; diff and conflict-marker checks PASS. The permission harness now supplies the real ownership query/schema, and source contracts retain the exact account + meeting checks with SQL aliases. PR CI is tracked separately.

Direct impact: Import read projection and imported-Class ownership checks only. Conditional provider effects: existing Import reuse/idempotency unchanged. Attendance/history, Google Calendar, permissions, stable Weekly Slot identities and Archive/Restore code remain unchanged. No migrations.

QA families: ZM/CLS/LES/RF; linked regression cases CLS-02/03/04/05, LES-02, TIM-01, RF-01/04, CAL-03, ZM-08, HIS-03, RPT-03, QR-01. These are handoff coverage, not staging PASS.

Staging deployment and real-role/provider QA NOT RUN. After separately authorized deployment, record deployed SHA, Malaysia timestamp, Main Admin/Teacher role and evidence. Verify 8817 displays review without wrong Class navigation; 5375 retains exact navigation within existing authorization; distinct IDs/imports and shared recurring weekdays behave correctly; ordinary creation/Add Slot and historical records/Calendar remain intact. Inspect Restore's existing provider resource read-only before any further action. No claim of FIXED until relevant CI and real staging QA pass.
