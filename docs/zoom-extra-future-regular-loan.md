# Proposed decision: Zoom Extra borrows a future Regular occurrence (Borrow, Move, Complete, Restore)

Status: PROPOSED, design only. Owner decisions recorded in section 10. Not implemented, no provider test run.
Baseline: `origin/main` at `5168def7b8b36368d579beb03b777886b02e5e17`.
QA families: ZM, LES, QR, TIM, RF, HIS, CAL (conditional).

## 1. Where the code is today

The recurring Zoom Extra flow already exists in `lib/zoom-extra-booking-lifecycle.ts`:

- Main Admin approval creates the BrightPath Extra lesson at once (`approveExtraZoomBooking`). The booking stays `BOOKED` / `DISABLED` until the processor attaches Zoom.
- The processor (`processExtraZoomBooking`, called from `processApprovedZoomExtras` in the Worker) picks a source with `findSource`: a **past, COMPLETED Regular** of the same Weekly Slot whose Attendance session is `CLOSED` and that has no live Replacement. It PATCHes that one spent occurrence to the Extra date and never moves it back.
- Shared safety already in place: `runZoomOccurrenceV3` (receipt `PREPARED -> MUTATING -> VERIFIED`, a lost PATCH response is reconciled by GET and never re-sent), the account-qualified series lock `zoom-v3-lock:<account>:<meeting>`, the source claim `zoom-extra-source:<lessonId>` and the occurrence claim `zoom-extra-occurrence:<account>:<meeting>:<occurrenceId>`.
- Replacement uses the V3 executor in `lib/zoom-lifecycle-v3.ts` (`REPLACE`, `CANCEL_REPLACEMENT`, reschedule). `CANCEL_REPLACEMENT` already PATCHes an occurrence back to its original Regular time, so "move back" is a proven primitive.

The gap: a new Class has no completed Regular, so `findSource` returns nothing and an Extra scheduled before the first Regular never gets a Zoom link. `docs/qa/zoom-account3-extra-request/README.md` describes this waiting state.

## 2. Proposed rule

Extra source selection becomes two-tier:

1. **Spent source (unchanged).** If a completed, attendance-closed Regular of the slot has an exact available occurrence, use it exactly as today. One PATCH, nothing to restore.
2. **Loan source (new).** Only if no spent source exists, borrow a future Regular occurrence, move it to the Extra time, and move it back after the Extra.

Reason for keeping tier 1 first: a spent source puts no future lesson at risk. A loan always has a window in which a real Regular has no Zoom occurrence at its own time, and a failed restore would break that Regular. The loan path should be used only when it is needed.

Replacement keeps its current lifecycle and code path. Extra loan code lives in its own orchestrator and shares only the low-level parts listed in section 7.

## 3. Choosing the occurrence to borrow

The loan source is the earliest Regular lesson that meets all of these:

- Same Class and same Weekly Slot as the Extra; same provider account, meeting ID and host (`resolveExtraZoomSeries`).
- `type='REGULAR'`, `status='ACTIVE'`, no Attendance session, no Substitute-specific provider change, not Soft Cancelled, no Replacement or pending Replacement request.
- It starts after the Extra's scheduled end. No minimum gap (owner decision, 12 Dec 2026).
- Zoom GET shows exactly one active occurrence at its exact start and duration (`captureZoomOccurrence`).
- No open loan already holds it (one loan per occurrence).

Owner decision (12 Dec 2026): borrow the nearest Regular, meaning the first one that starts after the Extra ends. Extra on 10 Dec with Regular 1 on 15 Dec borrows 15 Dec. Extra ending 12 Dec 10:00 with Regular 1 at 12 Dec 15:00 borrows Regular 1. An Extra on 16 Dec with Regular 1 on 15 Dec and Regular 2 on 22 Dec borrows 22 Dec, unless 15 Dec has completed by processing time, in which case tier 1 takes it as a spent source.

Two Extras cannot hold the same occurrence at once. Two Extras before the first Regular (10 Dec and 12 Dec) take two different occurrences (15 Dec and 22 Dec).

Consequence of having no gap: the restore window can be short (5 hours in the 12 Dec example). The restore trigger and deadline in section 4C account for this.

## 4. Lifecycle

One loan record per Extra booking, stored as an audit-log receipt like the existing ones (no schema migration):

```
zoom-extra-loan:<bookingId>
  phase: BORROWING | ON_LOAN | RESTORING | RESTORED | RETURNED_EARLY | NEEDS_REVIEW
  bookingId, extraLessonId, sourceLessonId (the borrowed Regular)
  snapshot: account, meetingId, hostId, joinUrl, slotId,
            originalOccurrenceId, originalStart, originalDuration, takenAt
  borrowReceipt:  zoom-extra-move:<bookingId>          (existing key, kind EXTRA)
  restoreReceipt: zoom-extra-restore:<bookingId>:<attempt>   (new key, kind EXTRA_RESTORE)
  restoreAttempts, nextRestoreAt
  currentOccurrenceId (latest verified id)
  restoreDueAt, restoreDeadline (= borrowed Regular start)
```

plus a claim `zoom-extra-loan-source:<regularLessonId>` that every other operation on that Regular can check cheaply.

### A. Borrow (first PATCH)

1. Under the series lock, write the loan record `BORROWING` with the full snapshot, the source claim and the occurrence claim in one batch. The snapshot is taken from a fresh Zoom GET, never re-derived later.
2. Run `runZoomOccurrenceV3` with `before = original Regular schedule`, `after = Extra schedule`. The PATCH is authorised only by the `PREPARED -> MUTATING` CAS.
3. GET verifies exactly one occurrence at the Extra time, siblings unchanged, parent recurrence unchanged. Save `verifiedOccurrenceId` as `currentOccurrenceId`.
4. Publish in one batch: booking `provider_status='BOOKED'`, loan `ON_LOAN`, release lock. The borrowed Regular lesson row in BrightPath is **not changed**: its date, time, teacher, QR, Calendar event and Class Detail card stay at 15 Dec.

### B. During the loan

- Class Detail, Timetable, Dashboard and History show the Extra (10 Dec) and Regular 1 (15 Dec) as today. Regular 1 gets a small "Zoom occurrence lent to Extra, return pending" note for Main Admin on the Zoom Schedule board instead of a provider-drift warning.
- Owner decision (12 Dec 2026): no new operation blocks during a loan. Edit Class, Regular Edit / Cancel / Soft Cancel, series-level updates, Archive, Migration Center, Zoom Restore and Substitute keep their current behaviour.
- Accepted risk, recorded so it is not rediscovered as a bug: a series-level Zoom write on the same meeting (`updateZoomMeeting` in `lib/zoom-class-sync.ts`, Class time or recurrence edit) can regenerate occurrences and overwrite the lent one. The borrowed Regular's own V3 actions already fail closed because its occurrence is not at its time. If a loan's occurrence is gone or moved by another operation, the restore GET will not find it at the Extra time; the loan goes to `NEEDS_REVIEW` and no blind PATCH is sent.

### C. Restore (second PATCH)

Trigger (owner decision, 12 Dec 2026). The restore runs at the earliest of:

- the Extra is `COMPLETED` and its Attendance session is `CLOSED`;
- the Extra's scheduled end plus `RESTORE_GRACE` (proposed 60 minutes), even if Attendance is still open;
- the borrowed Regular's start minus a safety margin (proposed 30 minutes), because with no minimum gap this can come before end plus grace;
- the Extra is cancelled (see E).

Waiting only for `CLOSED` is not enough: a teacher who forgets to finalise Attendance would leave Regular 1 without a Zoom occurrence. Restoring Zoom does not touch Attendance, so it does not need to wait for it. The grace period protects an Extra that runs late.

Steps:

1. Under the series lock, re-read the loan record. Write `RESTORING` and a new receipt `zoom-extra-restore:<bookingId>:1` with `before = Extra schedule`, `resource.occurrenceId = currentOccurrenceId` (the id verified after the first PATCH, never the original one), `after = snapshot.originalStart / originalDuration`.
2. `runZoomOccurrenceV3` PATCHes back and GETs. Verification requires exactly one occurrence at the original start and duration, siblings unchanged, parent unchanged, the Extra-time occurrence gone.
3. Publish in one batch: loan `RESTORED`, `currentOccurrenceId` = verified id, the Regular's `zoom-v3-resource:<regularId>` pointer updated to the verified id, source and occurrence claims released, lock released.

Recovery cases, all driven by receipts and GET. The borrow PATCH keeps the current rule (never re-sent). The restore PATCH is retried automatically, but only after a GET proves the previous attempt did not take effect:

| Situation | What the processor does |
| --- | --- |
| First PATCH sent, response lost | GET. If the occurrence is at the Extra time, continue to VERIFIED. If not, stay `MUTATING` and keep the lock (current rule). |
| First PATCH verified, publish failed | Next run sees `VERIFIED`, re-checks guards, publishes. No new PATCH. |
| Restore PATCH response lost | GET. If the occurrence is back at the original time, mark VERIFIED and publish. |
| Zoom already restored but DB not updated | Same as above: GET proves it, publish from GET alone. |
| Restore PATCH rejected, or GET shows it unchanged | Automatic retry (below). |
| GET shows the occurrence missing, at a third time, duplicated, or parent/siblings changed | No PATCH. Loan `NEEDS_REVIEW`, Main Admin email and board alert at once. |
| Still not `RESTORED` at `restoreDeadline` (borrowed Regular start) | Retries stop (Zoom may refuse a start time in the past). Loan `NEEDS_REVIEW`, Main Admin email and board alert. |

Automatic restore retry (owner decision, 12 Dec 2026: no manual button, the system PATCHes back by itself):

1. A retry is allowed only when a fresh GET is conclusive that the last attempt changed nothing: exactly one active occurrence at the Extra time with id `currentOccurrenceId`, no occurrence at the original Regular time, parent recurrence, topic, timezone and siblings equal to the loan snapshot.
2. Under the series lock, the processor closes the old attempt receipt as `FAILED_UNCHANGED` (CAS on its exact `MUTATING` content) and writes attempt `n+1` as `PREPARED` in the same batch. That CAS is the only thing that authorises the next PATCH, so two workers cannot both retry.
3. The new attempt runs through `runZoomOccurrenceV3` unchanged: PATCH, then GET.
4. Back-off between attempts: 2, 5, 10, then every 15 minutes (`nextRestoreAt`), until `restoreDeadline`. The first failure also posts a board warning so Main Admin can see it early; no action is required from them.

This is a deliberate, scoped exception to the "a lost response never authorises a second write" rule: it applies only to the loan restore, and only after GET proves the earlier write did not land. It does not change the borrow PATCH, Replacement, or the open question in `docs/qa/zoom-account3-extra-request/README.md`.

### D. Extra rescheduled before it starts

- New time still ends before the borrowed Regular and the borrowed Regular is still the nearest one: PATCH the same occurrence from the current Extra time to the new Extra time (a normal V3 move, same loan).
- Otherwise: restore first, then run source selection again for the new time.

### E. Extra cancelled

- Before Zoom is attached (`UNPUBLISHED`): existing `cancelUnpublishedExtra`. No loan exists.
- After borrow, before the Extra starts: cancel the Extra in BrightPath and restore the occurrence immediately (loan `RETURNED_EARLY`). Mirrors `CANCEL_REPLACEMENT`, which already moves an occurrence back.
- After the Extra has started (Soft Cancel): BrightPath-only cancel as today; the restore trigger still fires on scheduled end plus grace.
- The borrowed Regular is never cancelled or hidden by any of these paths.

### F. What the borrowed Regular looks like when it is time to teach

After restore it is an ordinary Regular: same lesson ID, same join URL (recurring meeting link is per series), occurrence at its original time. Start QR, Attendance finalise and Calendar behave as if the loan never happened.

## 5. Why Extra and Replacement stay separate

| | Extra loan | Replacement (unchanged) |
| --- | --- | --- |
| Source | Future ACTIVE Regular (only when no spent source) | The exact Regular it replaces |
| BrightPath source row | Untouched throughout | Marked `REPLACED` |
| Number of provider moves | Two (borrow, return) | One, plus one on cancel |
| Ends with | Occurrence back at Regular time | Occurrence stays at Replacement time |
| Orchestrator | New `lib/zoom-extra-loan.ts` | `executeZoomLifecycleV3` |

`executeZoomLifecycleV3` keeps refusing Extra lessons (`'Extra lessons retain their existing workflow.'`). No new `kind` is added to it.

## 6. Invariants this must keep

- Class Model V2, stable Weekly Slot IDs, independent per-slot provider mapping.
- The borrowed Regular's lesson row, QR credential, Attendance, Lesson Notes and Google Calendar event are never written by the loan.
- Extra has its own date, lesson row and Attendance (already true).
- No new Zoom meeting is created by an Extra. No POST, no DELETE.
- Every PATCH is preceded by a durable CAS and followed by a GET. A lost response never authorises a second PATCH.
- Main Admin vs Teacher vs Substitute permissions unchanged; approval stays Main Admin only, the restore is system-driven.
- Google Calendar ownership and sync unchanged; the loan is invisible to Calendar.

## 7. Code shape

Shared, unchanged: `patchZoomMeetingOccurrence`, `getZoomMeeting`, `captureZoomOccurrence`, `runZoomOccurrenceV3`, series `lock` / `lockKey`, `zoomV3ExtraTimeBusy`, receipt CAS helpers.

New module `lib/zoom-extra-loan.ts`:

- `findLoanSource(db, booking, series)`
- `borrowForExtra(db, bookingId)` (called by `processExtraZoomBooking` only when `findSource` finds no spent source)
- `restoreExtraLoan(db, bookingId)`
- `processExtraLoans(db)` (Worker cron, next to `processApprovedZoomExtras`)
- `openLoanForRegular(db, lessonId)` (read-only, for guards and projections)

Small changes elsewhere: a projection field on the Zoom Schedule board; cancel/reschedule hooks for recurring Extras. No new guards in other operations (section 4B).

Rollout behind a flag `ZOOM_EXTRA_LOAN_ENABLED`, off by default. With the flag off, behaviour is identical to today.

## 8. Change impact assessment (before coding)

- Change target: recurring Zoom Extra source selection and provider lifecycle.
- Expected rule: sections 2 to 4, once approved.
- Direct consumers: `processExtraZoomBooking`, `processApprovedZoomExtras` (Worker), `recurringExtraIdentity`, Extra cancel / soft cancel / restore in `app/api/app/route.ts`, Zoom Schedule board projection, booking status lookup.
- Conditional: booking emails (PR #386 "Zoom Meeting Ready" fires after borrow verify, not after restore). V3 Regular actions, `zoom-class-sync.ts` series writes, Archive, Migration Center and Zoom Restore are not changed; their interaction with an open loan is the accepted risk in section 4B.
- Not affected by design: Replacement lifecycle, QR, Attendance finalise, Lesson Notes, Google Calendar, Reports.
- Tests to add: restore auto-retry after a conclusive unchanged GET; no retry when GET shows a third state; two workers cannot both retry (CAS); retries stop at the deadline; borrow happy path; spent source preferred over loan; gap rule; two Extras take two occurrences; lost PATCH on borrow and on restore; Zoom already restored with DB stale; restore trigger by CLOSED, by grace and by borrowed-Regular margin; nearest Regular chosen; two Extras never share an occurrence; cancel before start restores; reschedule keeping and losing the same source; loan occurrence moved by another operation goes to NEEDS_REVIEW without a PATCH; flag off equals current behaviour. SQLite and PostgreSQL.
- QA IDs: ZM-01, ZM-05, ZM-06, ZM-08, LES-02, QR-01, TIM-01, RF-01, HIS-03; CAL-03 as a no-change check.

## 9. Gate 0: real Zoom staging experiment (before any code merges)

No repository test can answer these. Run on a staging Zoom account with a throwaway recurring meeting (weekly, 4 occurrences, first occurrence D1):

1. GET, record `occurrence_id`, `start_time`, `duration`, `status` for all occurrences, plus meeting `start_time`, `recurrence`, `join_url`.
2. PATCH occurrence D1 to D1 minus 5 days (earlier than the series start, the new-Class case). GET. Record: did Zoom accept it, new `occurrence_id`, did meeting `start_time` or `recurrence` change, are siblings unchanged, does the old id still appear.
3. Start and end a meeting at the moved time with the host. Confirm the join URL works.
4. PATCH the moved occurrence back to the original D1 time using the **new** id. GET. Record the id (is it equal to the original?), siblings, `recurrence`, `start_time`.
5. Start a meeting at the restored D1 time. Confirm it works.
6. Repeat 2 to 4 moving D2 (not the first occurrence) to a date between D1 and D2.
7. Edge: PATCH while a meeting on that occurrence is live (does the live meeting continue?). This sets `RESTORE_GRACE`.

Record each step as PASS / FAIL / BLOCKED with timestamps, account, meeting ID and raw GET bodies. If step 2 or 4 fails, the loan design is not viable as written and needs a redesign before coding.

## 10. Owner decisions

Decided 12 Dec 2026:

- Loan is a fallback only. A completed, attendance-closed Regular is always used first.
- Borrow the nearest Regular that starts after the Extra ends; no minimum gap. Two Extras never share an occurrence.
- No operation is blocked during a loan (accepted risk in section 4B).
- Restore runs at the earliest of Attendance CLOSED, Extra end plus 60 minutes, or borrowed Regular start minus 30 minutes.
- A failed restore is PATCHed back automatically (section 4C). No manual retry button.

No decisions are open. Next gate: the Zoom staging experiment in section 9.
