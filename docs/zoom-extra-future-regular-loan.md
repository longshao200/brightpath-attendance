# Zoom Extra: borrow a future Regular, fall back to a completed one

This replaces the off-by-default design from #395. The owner confirmed on 15 December 2026:

- Delete the `ZOOM_EXTRA_LOAN_ENABLED` flag. Every new approval uses the rules below. Rollback means redeploying the previous version.
- Lend a one-off (type 2) Class meeting as well as a recurring (type 8) one.
- When no future Regular can be lent at that moment, move a completed Regular's spent occurrence for good. When neither exists, block with a notice to create a Zoom meeting manually.

This supersedes the 29 November rule in `docs/lesson-platform-override-v2.md` that blocked a Class with no recurring Zoom mapping. No deployment, schema change or real Zoom test is included.

## Flow

```mermaid
flowchart TD
  A["Admin approves Extra"] --> B["GET Class meeting, read type"]
  B -->|8 recurring| C["Last future Regular with an exact occurrence"]
  B -->|2 one-off| D["Last future Regular at the meeting's own time"]
  B -->|other| X["Block: no fixed lesson time"]
  C --> E{"Future Regular can be lent now?"}
  D --> E
  E -->|Yes| F["Receipt: loan, type, original time; claim"]
  E -->|No| G{"Completed Regular, attendance closed, occurrence still in Zoom?"}
  G -->|Yes| H["Receipt: permanent move; claim"]
  G -->|No| Y["Block: create a Zoom meeting manually"]
  F --> P["PATCH: occurrence_id for type 8, meeting time only for type 2"]
  H --> P
  P --> V["GET verifies, publish Extra with the same link"]
  V --> L{"Loan?"}
  L -->|No| Z["Done, nothing to return"]
  L -->|Yes| R["Return on Cancel or after the Extra, same type"]
  R --> Q{"GET verifies return?"}
  Q -->|Yes| S["Release claims"]
  Q -->|Unchanged| R
  Q -->|Drift or Regular start| M["Main Admin review"]
```

## Selection

The approval and every Worker tick (once a minute) try in this order. A blocked attempt is shown to the Main Admin at approval and retried by the Worker until the Extra start time passes.

1. Loan. The last ACTIVE Regular of the Class on its Zoom meeting, over all Weekly Slots (owner decision 2026-12-25; before that the nearest one), whose MYT date is after today and whose start is after the Extra end. Exclude substituted, attended, replaced, pending replacement, one-off restored or claimed sources.
2. Fallback. The latest COMPLETED Regular with closed attendance whose occurrence is still in Zoom at its exact time. The move is permanent. This is the selection used before #395.
3. Neither: block with "Create a Zoom meeting for this Extra manually."

Approvals saved without `futureLoan: true` in the approval receipt (before #395, or while its flag was off) keep completed-only selection.

BrightPath keeps rows for the next eight lessons of a Weekly Slot only. When the last lesson has no row, or a row retired by the eight-lesson window, the loan writes or reactivates it in the same transaction, with the deterministic Regular ID. The window keeps that row while it is lent. While the Worker still has to move the last lesson to its own time, the loan waits for the next tick; an Extra that starts within one hour takes the latest lesson that is ready.

When Edit Class makes another lesson the last one (End Date earlier or later, a row added or removed), each on-loan Extra borrows that lesson instead (`followLastLesson` in `lib/zoom-kept-lessons.ts`). The Extra keeps its own date, time and link. The day it held becomes a normal lesson again, or leaves the schedule. Two Extras hold the last two lessons. Save is refused only when no lesson after the Extra is left to borrow. A returned lesson follows the weekly schedule like any other.

## Meeting types

The Worker reads the meeting `type` on every attempt.

- Type 8 (recurring): unchanged. The occurrence must exist once at the Regular's exact time and duration. PATCH always carries `occurrence_id`; `patchZoomMeetingOccurrence` still refuses an empty ID.
- Type 2 (one-off): the meeting itself is the lesson. Its `start_time` and `duration` must equal the Regular's. PATCH goes to the meeting with only `start_time` (UTC) and `duration`, so topic, timezone, settings and link stay. The receipt records `meetingType: 2` and an empty occurrence ID. A Regular that already has a V3 lifecycle pointer is not lent, and the return writes no pointer, because V3 reads a type 2 pointer as a restored one-off.
- Any other type: block. There is no fixed time to lend.

One one-off meeting can serve one Extra at a time, because the occurrence claim key is the account and meeting ID. While it is lent, the Regular has no meeting at its own time until the return.

## Return

The Worker returns a loan on the first tick after the Extra ends with closed attendance; otherwise at the earlier of end plus 60 minutes or Regular start minus 30 minutes. Owner clarification (16 December 2026): a committed manual Cancel triggers the same return immediately, including after the Extra has started. The scheduled Worker also returns already-cancelled loans if the immediate job is missed. Only loans are returned; permanent completed-Regular reuse remains a local Soft Cancel. A cancelled Extra can be restored/requeued only before its scheduled start, as before. GET verifies the return. An unchanged meeting is retried after 2, 5, 10 and 15 minutes. Drift, a changed type or reaching Regular start stops provider writes and flags Main Admin review.

## Change impact

- Direct: `app/api/app/route.ts` (schedule return after committed Cancel), `lib/zoom-extra-booking-lifecycle.ts` (selection, both PATCH sites, verified-ID checks, return publication), `lib/zoom-occurrence-v3.mjs` (one-off rows in the return check), `lib/zoom-api.ts` (flag removed), `wrangler.staging.jsonc`.
- Downstream, reading the Extra lesson row and receipt as before: Class Detail, Timetable, Dashboard, Zoom Schedule board and meeting link, approval email, Extra QR and attendance, Main Admin loan notices. The Regular row, QR, notes, attendance and calendar are not written.
- Conditional: Edit Class and Class sync move a lent occurrence back to the Extra after a weekly change and update its return time (`lib/zoom-kept-lessons.ts`, 2026-12-25). Restore V3 and account migration do not read loan claims. A write to a lent meeting is caught at return as drift and goes to Main Admin review; it is not prevented. Restore V3 shares `zoom-occurrence-v3.mjs`; its tests must stay green. Google Calendar follows the existing Extra sync (CAL-03, conditional).
- Unchanged: Class Model V2 and Weekly Slot IDs, no whole-series write, no new meeting, server permission checks, no schema change.

QA scope: ZM-01, ZM-05, ZM-06, ZM-08, LES-02, QR-01, TIM-01, RF-01, RF-04, HIS-03 and conditional CAL-03.

## Before production

Run on staging with a dedicated test meeting of each type, with separate authorization: lend and return, the permanent fallback move, cancellation before and after start, a failed and a lost response. Confirm that Zoom accepts a PATCH on a meeting or occurrence that has already been held, and that the join URL, host, topic and other occurrences do not change. No result counts as PASS before that run.
