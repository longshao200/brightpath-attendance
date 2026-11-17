# Proposal: lesson lifecycle after start (Cancel / not-held / auto-finalize)

Status: **PROPOSAL for Product Architect review. Not implemented.** Source incident: `replacement-false-completion-20261117.md`.

## Problem
1. After a lesson's start, the Teacher has no supported action: Cancel, Edit and Replace are all blocked by the V3 time guard
   (`lib/zoom-lifecycle-v3.ts`, "Historical or started lessons cannot be changed.").
2. At QR expiry the scheduled finalizer (`lib/attendance-auto-finalize.ts`) creates a session for any ACTIVE lesson with a
   provisioned QR, marks every enrolled Student ABSENT/FINALIZED and sets the lesson COMPLETED, even when nobody opened
   Attendance, scanned or confirmed the lesson was held. History then presents an unheld lesson as a normal completed one.
3. The schema has no "not held" outcome (`lesson_instances.status` ACTIVE/REPLACED/COMPLETED/CANCELLED;
   `attendance_records.status` has no not-recorded value). One session per lesson (`attendance_sessions_lesson_unique`)
   prevents keeping the evidence of a failed date while moving the same lesson.
4. `attendanceCorrectionAudit` only audits `method='QR'` records; FINALIZED Absents can't be corrected with provenance.

## Decisions requested
- D1. Post-start Teacher action "Lesson did not take place": allowed until the QR cutoff (or until N hours after end)?
  Result: lesson CANCELLED (exact occurrence only), no Attendance, Replacement rebooking offered. Zoom: no provider write for a
  past occurrence.
- D2. Auto-finalize when there was zero activity (no scan, no manual mark, no Teacher open): keep as COMPLETED/all-Absent, or
  hold as "Unconfirmed" until the Teacher/Admin confirms (held → finalize Absent; not held → D1)?
- D3. Representation: either a lesson status `NOT_HELD` (migration + every projection) or CANCELLED with
  `reason_code='NOT_HELD'`, plus session VOID for auto-created sessions. Recommendation: CANCELLED + reason code + VOID (no
  new enum, existing projections already hide CANCELLED/VOID), with a migration allowing a lesson to keep a VOID session
  while getting a new one (partial unique index `WHERE status<>'VOID'`).
- D4. Extend correction provenance to FINALIZED records (audit original status/method, Admin-only).
- D5. The Zoom past-occurrence rule: when a Replacement's own occurrence has passed, is moving it (PATCH with previous
  occurrences) allowed, or must a new booking be made?

## Impact (for the design pass)
Class Detail, Dashboard, Timetable, Zoom Schedule occupancy, Attendance/History, Reports (attendance rates must exclude
not-held), QR lifecycle (credential alignment Regular→Replacement), Google Calendar cleanup for past events, V3 receipts.
Invariants to keep: Class Model V2, stable Weekly Slot IDs, exact-occurrence Cancel, Replacement→exact Regular linkage,
same account+meeting Zoom reuse.

## Related exposure
Replacement `e6733792` (21 Nov 2026 17:30) has the same QR alignment shape and would be auto-completed as Absent if not held.
