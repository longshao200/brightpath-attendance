# Zoom Regular / Replacement recovery and board reconciliation — 13 Oct 2026

Base: successfully fetched `origin/main`, **2afb5f30895379280cb59a10dc9adad1092051d5**; isolated branch `repair/zoom-regular-replacement-recovery-20261013`. Includes merged #208 Teacher A/B updates, #207 Student bulk removal, #206 Teacher permanent removal, and #202/#203 exact Restore/provider and Calendar safeguards. These features, migrations, deployment configuration, Import and Calendar UI were not redesigned.

## Evidence and provider-contract limits

Read Notion Current Requirements, QA & Bugs and Development Progress and the latest merged GitHub PRs. This user's current rules override the older instruction to leave Zoom Replacement sources REPLACED. The requested `system bug (4).docx` has no attachment reference in this chat and was absent from the selected workspace/library/shared directories. Its text and screenshots were **not read**; the supplied symptom descriptions are user evidence, not independently reviewed screenshot evidence. Requested reattachment while continuing the available investigation.

Current official Meetings OpenAPI retrieval was attempted at `https://developers.zoom.us/api-hub/meetings/methods/endpoints.json`. The environment proxy refused the CONNECT tunnel with HTTP 403. This is a **network-policy refusal**, not Zoom's provider response or proof that the scope is missing. The reachable official `https://raw.githubusercontent.com/zoom/api/master/openapi.v2.json` is obsolete: its README explicitly says the definition is no longer maintained. It cannot establish current recovery capability. Older repository investigations distinguish meeting-level `PUT /meetings/{meetingId}/status` recover from deletion of one recurring occurrence, and establish no occurrence selector for a preserved live series. **Current-contract refresh remains BLOCKED.** No meeting-level recover, undocumented occurrence query/body, recurring PATCH, new meeting or series recreation is introduced.

The runtime environment reports no configured Zoom credentials, runtime variables or outbound account identities. No actual Zoom account/token scope was independently checked. Each provider call still uses the exact account key from the saved slot/meeting or booking mapping. Fresh OAuth responses now emit only `{providerAccountKey, freshToken, recoverScopePresent}`; the flag is null if Zoom omitted scope metadata. Tokens, credentials, account IDs, headers and raw response text are not logged. A configured App scope does not prove the cached token contains it. Reissue/expire the affected account's cached token under the operator's approved configuration workflow and inspect the safe metadata for **each actually used account**. Presence of `meeting:update:status:admin` remains informational and does not enable an unsupported individual-occurrence operation.

**A deleted occurrence is not restored by this repair.** It stays blocked until its original exact provider identity is available again or a supported recovery contract is obtained. Existing-occurrence verification is explicitly reported as such; safety rejection and local ACTIVE alone are not successful recovery.

## Confirmed local causes and implementation

1. `cancel_lesson` excluded Zoom from original Regular reactivation. Cancellation now commits first, including booking/provider cancellation receipts. A separate source phase verifies only the linked original Regular's Class, stable slot, saved scheduled Teacher, eligible future Malaysia date/start/end/duration, account, meeting, host and original occurrence receipt. It updates REPLACED to ACTIVE only after provider confirmation and local lifecycle/CAS guards. The same source phase runs on an already-cancelled Replacement retry. A confirmed booking cancellation receipt avoids another provider delete after a failed local write.
2. Partial success was not represented. Responses preserve `cancelledOccurrence: CANCELLED` and separately return `originalRestoreStatus: RESTORED | BLOCKED | UNCONFIRMED`, `reactivatedOccurrence` or an explicit warning/next step. Restore success and blockage have audit records. Failure to finish the second phase never relabels the cancelled Replacement ACTIVE. Class Detail exposes original Regular Restore when its Replacement is cancelled; Zoom Extra/Replacement themselves remain non-restorable. Non-Zoom restore rules remain available.
3. Zoom token, provider fetch and JSON parsing had no deadline. They now share an eight-second abort/deadline per request, including error-body parsing. Lifecycle client fetch/body have a 60-second deadline; timeout says final status is unconfirmed and requires authoritative refresh before exact retry. Both drawers finish busy in `finally`, and Class Detail Restore uses the existing immediate ref lock to reject repeated clicks. Class Detail Restore refresh is background work, so a delayed bootstrap does not keep the mutation spinner running after confirmation.
4. Schedule GET included cancelled/replaced lessons, so a background refresh put a removed card back in its time cell. Default board projection now excludes CANCELLED/REPLACED/REJECTED while preserving database/Class Detail history. Immediate mutation reconciliation removes the exact occurrence, including a previously virtual slot/date identity, adds a confirmed restored Regular with its original teacher/provider identity, and closes the target drawer. Mutation completion invalidates old board and Home reads before applying the projection. Existing private Teacher notifications and authoritative scoped refreshes remain in place for A/B.
5. Restore checked meeting ID/duration but did not require host/type or an unambiguous mapping. It now checks recurring type 8 and the saved host, rejects ambiguous or contradictory slot-resource mappings, rechecks mappings after provider reads, and uses atomic local Class/slot/schedule/Teacher/history guards. A missing original occurrence receipt cannot accept a lookalike at the same time. Replaced sources must have no live competing Replacement. OPEN/CLOSED history and sibling/series identities are retained.
6. Class Detail located linked Replacements by date alone. It now resolves the exact `replaces_lesson_id`; legacy fallback is limited to slotless same-date records. Restored projections also apply the server-cleared reason, avoiding stale Replacement text.

Touched application files: `app/api/app/route.ts`, `app/api/zoom-schedule/route.ts`, `app/page.tsx`, `components/zoom-schedule.tsx`, `lib/zoom-class-sync.ts`, `lib/zoom-api.ts`, `lib/zoom-one-off-booking.ts`, `lib/lesson-cancellation-state.mjs`.

## Minimum alternative for the one blocked Regular — proposal only

First ask the Zoom account owner/support whether the **original deleted occurrence** can be restored externally on its original account/host/series. If that supported owner operation preserves its original occurrence, meeting ID and Join link need not change. BrightPath's Restore then verifies the saved original receipt before activation. No owner/provider operation was performed here.

If exact recovery is impossible, the smallest application fallback to review is **one separately approved one-off Zoom meeting for this Regular**, preserving its local Regular lesson ID, slot ID, scheduled Teacher and CLOSED audit/history, without modifying the recurring series or siblings. It needs a per-lesson provider override integrated with the existing provider/Calendar identity architecture and audited/idempotent creation, rather than changing the Regular into an Extra or silently rewriting the series mapping. This proposal is not implemented or executed.

| Identity | Proposed one-off fallback |
| --- | --- |
| Local Regular / slot / scheduled Teacher | Preserve |
| Existing recurring meeting and siblings | Preserve |
| This lesson's provider meeting ID | **New ID** |
| Old recurring occurrence ID | Retain in cancellation history; new type-2 meeting has **no recurring occurrence ID** |
| Join link for this Regular | **New Join link**; siblings keep original link |
| Zoom account and host | Explicitly select/verify original intended account and host; do not move silently |

Product review must approve the changed provider ID/link and per-occurrence override before any new meeting is created. There is no automatic fallback or recovery experiment.

## Local verification

Actual route/service SQL against local SQLite, real component handlers, fake provider fetch/body and the existing full local PostgreSQL/PGlite and native workerd suite. New tests cover both accounts, FIXED/TEAM, multi-slot identity, Replacement partial cancellation/recovery/retry, Regular Restore, missing/deleted occurrence and original receipt, wrong host/meeting/mapping, concurrent OPEN/CLOSED/Teacher/schedule changes, provider rejection, request/body timeout, cached-vs-fresh scope semantics, board GET A/B visibility, immediate board removal/restoration, stale in-flight responses and same-date sibling source selection. Outsider access is rejected; sibling rows remain byte-for-byte unchanged. Provider simulations do not invent an occurrence-recovery API.

An initial full run lacked the lockfile's PGlite/workerd dependencies and a SQLite CLI; installed through `npm run install:ci` and unpacked a Debian SQLite CLI under ignored `work/`. No package/lockfile change or real migration. Final validation: full `npm test` **1153/1153**, 0 skipped; independent `npm run build` PASS; lint **0 errors / 5 existing warnings**; diff check and tracked conflict scan PASS. Supplemental `npx tsc --noEmit` is not green: the freshly fetched base and this head both report the same 32 diagnostic locations/codes/properties (union ordering and line numbers differ); no new diagnostic category was introduced. This existing typecheck limitation is not presented as a PASS. Source-only contract expectations were updated alongside the actual behavior tests; validation is not based on static assertions alone.

## Acceptance status and minimum staging retest

| Status | Items |
| --- | --- |
| **已实现** | Independent Replacement cancellation/source phase, confirmed-existing exact Regular activation, audit/retry and history guards, timeout/busy handling, exact board removal/addition and stale-read protection; prior bulk/Teacher fixes retained |
| **需配置 / evidence** | Secure per-account token reissue/safe scope evidence; authorized access to current official OpenAPI; supplied DOCX attachment; actual deployed SHA and account/slot/meeting/occurrence metadata |
| **需产品决定** | One-off fallback and changed meeting ID/Join link if original occurrence recovery is impossible; do not equate fallback with recovery of original provider history |
| **待 staging retest** | Actual A/B FIXED/TEAM Cancel/Restore on safe QA fixtures; exact provider presence/absence, duration/host/account/IDs, drawer/board and all shared projections; known-state retry and history preservation |
| **仍 BLOCKED** | Automatic restoration of a deleted single recurring occurrence; current official contract refresh and actual account/token scope inspection |

After an independently authorized deployment, record its actual SHA. On approved QA resources, verify Class, original lesson, stable slot, scheduled Teacher, provider account and host, meeting/occurrence IDs and Malaysia schedule. Run A cancels/B observes and B restores/A observes through Class Detail, Dashboard, Timetable and Zoom Schedule. Confirm cancellation removes only the target card and drawer, restore re-adds only the exact Regular, partial failure shows separate phase results, and repeated requests create/delete nothing extra. Confirm CLOSED history and siblings/series retain identity. For deleted occurrence, keep BLOCKED until the owner recovery or a reviewed alternate operation is available. No staging result is claimed from local mocks.

No merge, deploy, real migration, real Zoom/Calendar call, true/QA history deletion or unrelated UI redesign was performed.
