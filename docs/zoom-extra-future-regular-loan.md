# Recurring Zoom Extra borrowing

This implementation supersedes the two-tier proposal in #392. It is off by default. Only the literal server setting `ZOOM_EXTRA_LOAN_ENABLED=true` opts new approvals into borrowing. No deployment or real Zoom test is included.

## Selection and return

```mermaid
flowchart TD
  A["Approve recurring Extra"] --> B{"Loan enabled at approval?"}
  B -->|No| C["Existing completed Regular flow"]
  B -->|Yes| D["Find nearest eligible Regular"]
  D -->|None| E["Keep Extra approved and waiting"]
  E -->|Worker| D
  D -->|Found| F["Reserve lesson and occurrence"]
  F --> G["PATCH one occurrence to Extra time"]
  G --> H{"GET confirms move?"}
  H -->|Yes| I["Publish Extra and release series lock"]
  H -->|Uncertain| J["Recheck by GET only"]
  J --> H
  I --> K["Worker checks end or cancellation"]
  K --> L["PATCH verified ID back to Regular time"]
  L --> M{"GET confirms return?"}
  M -->|Yes| N["Update pointer and release claims"]
  M -->|Unchanged| O["Back off and recheck"]
  O -->|Verified unchanged| L
  M -->|Drift or deadline| P["Main Admin review"]
```

Choose the earliest materialized ACTIVE Regular in the same class and weekly slot whose local date is strictly later than today's date in Asia/Kuala_Lumpur **and** whose start is strictly after the scheduled Extra end. Recheck the date at the outbound PATCH. This permits a later Regular on the Extra date when approved on an earlier day. A return to the original time is still allowed on the Regular date.

Exclude substituted, attended, replaced, pending replacement, one-off restored or claimed sources. Require a single exact live occurrence, matching account, meeting, host, duration and any prior verified pointer. An enabled approval never falls back to a spent occurrence. Turning off the flag pauses unstarted loan approvals. Past approvals retain their original mode. In-flight verification and returns continue.

The approval API and scheduled Worker share one receipt at `zoom-extra-move:<bookingId>`. The loan snapshot includes the original resource, schedule, prior pointer and both V3 mutation receipts. Claims prevent concurrent use. Each outbound or return PATCH needs the series lock and a successful atomic receipt transition. GET checks the parent, siblings and latest occurrence ID. No new meeting or whole-series write is allowed.

The existing Worker starts the return on the first tick after the Extra ends and attendance is closed with a completed lesson. Otherwise it uses the earlier of end plus 60 minutes or Regular start minus 30 minutes, bounded below by Extra end. A pre-start cancellation triggers an early return on the next tick. Restoring that Extra requeues selection under its existing lesson ID. A later cancellation keeps the normal end rule.

The return uses the verified post-borrow ID. Retry after 2, 5, 10, then 15 minutes only when GET confirms the exact unchanged pre-image. At Regular start prohibit further PATCH requests. Escalate drift or an unverified deadline through Zoom Schedule and the Main Admin email delivery ledger. Preserve claims for investigation. Check the account, host, parent, siblings, original schedule, latest ID and receipt before manual reconciliation.

## Scope and release checks

No schema change. The Regular row, QR, attendance, notes, calendar and Replacement lifecycle remain independent. Existing permission checks apply. Only Main Admin sees loan notices. The existing Extra UI has no reschedule operation. Unexpected schedule drift requires review. An external series regeneration can invalidate a loan. A gap shorter than a Worker interval may leave no return attempt before the deadline.

Before enablement, use an isolated, explicitly approved staging meeting. Verify both PATCH/GET pairs, including whether Zoom permits moving an elapsed occurrence back, any ID rotation, join URL, parent and siblings. Check cancellation, failed responses, Teacher visibility, printed QR, attendance and lesson history, timetable and calendar against the deployed SHA. Do not enable without real provider evidence.

QA scope includes ZM-01, ZM-05, ZM-06, ZM-08, LES-02, QR-01, TIM-01, RF-01, RF-04, HIS-03 and conditional CAL-03.
