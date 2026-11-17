# Incident: 17 Nov 2026 Replacement auto-completed as Absent (read-only investigation)

Status: **Phase 1 complete. Decision: Option B (reschedule in place; audited removal of auto-finalized Attendance). Repair code ready; Staging deploy + Zoom write awaiting explicit authorization.**
Captured: 2026-11-17 ~20:01 MYT. Baseline `origin/main` = `aae404406de1b40ea622206e82c400b44b1e4173`.
Notion: not read in this session (no live sync claimed).

## Target environment (verified)
- Worker `brightpath-attendance-staging` → Hyperdrive `47275361c2aa4fdfb4a511c87c4e45c5` (`brightpath-staging-supabase`)
  → origin host `db.xuudylagbzxigkovxdpd.supabase.co` = Supabase project `brightpath-staging`, schema `brightpath`.
- Note: `docs/staging-data-reset-dry-run.md` lists the ref as `xuudvlagbzxigkoyxdpd` (v/y transposed). The live Hyperdrive binding is authoritative.
- Records exist in Staging. Production was not touched.

## Exact records (before-state; unchanged)
| Record | ID | State |
|---|---|---|
| Class | `1722c0b7-544b-4df1-a917-56074d5e9f75` | ACTIVE, ZOOM, teacher TAN YOU QUAN `cb74f0ff-…` |
| Weekly slot | `05304ae5-f94c-4aff-b11f-c28a8652e666` | unchanged |
| 15 Nov Regular | `regular:1722c0b7-…:05304ae5-…:2026-11-15` | REPLACED, 16:15–18:15, reason "Replacement scheduled" |
| 17 Nov Replacement | `bbc6cffb-314f-4030-b5cb-46a22de1b9d7` | **COMPLETED**, 17:30–19:30, replaces 15 Nov, original_occurrence_date 2026-11-15, qr_revision 1, updated 11:45:43.524479Z |
| Attendance session | `5301b959-1121-4e42-ae46-fbf3140d6ecf` | CLOSED; opened_at = closed_at = 11:45:43.524479Z; expires_at 11:45:00Z; all_marked_at null; lesson_note null |
| Attendance record | `437f1e57-fe5c-4915-8264-3fde661874ee` | student `68599734-…` (Fong Yu Hong), **ABSENT / FINALIZED**, check_in_time null |
| QR credential | lesson `…:2026-11-15`, active_lesson_instance_id → `bbc6cffb-…` | revoked 0, revision 0, first_check_in_at null, manual_activated_at null |
| Zoom booking | `994bbce8-420d-4eb8-926a-97f637eb8cbc` | BOOKED / provider BOOKED, ZOOM_ACCOUNT_2, mtg 88384626870, 17 Nov 17:30–19:30 |
| V3 receipt | `zoom-v3:booking-994bbce8-…` | REPLACE, PUBLISHED, 2026-11-14 17:03:10Z |
| V3 pointer | `zoom-v3-resource:bbc6cffb-…` | ZOOM_ACCOUNT_2 / 88384626870 / host AkoTehWiSoCidrOFakynGw / occurrence `1794730500000`, schedule 2026-11-17T17:30+08:00, 120 min |
| Google Calendar | `lesson_calendar_links` | **no rows** for 15 Nov, 17 Nov, 21 Nov, 22 Nov (only a LESSON_CALENDAR_PREFERENCE enabled audit) |

22 Nov Regular (REPLACED) is a **separate** operation: V3 REPLACE `zoom-v3:booking-568f1bac-…` by a different actor,
occurrence `1795335300000` moved to Replacement `e6733792-5cf0-4f96-be75-883b03a2c6f6` (21 Nov 17:30–19:30, ACTIVE).
Its 17 Nov 09:12:57Z update was only a calendar-preference toggle. Not related; leave unchanged.

## Root cause
1. **Cancel blocked** — only source of the message: `lib/zoom-lifecycle-v3.ts:290`. For `CANCEL_REPLACEMENT`
   (`app/api/app/route.ts` → `zoomV3LessonAction`), `before` = the Replacement's own V3 pointer schedule (17 Nov 17:30 MYT)
   and `after` = the same. The guard rejects once `startTime <= now`, so the attempt was made at/after 17:30 MYT on 17 Nov.
   The guard throws before the receipt INSERT, so no DB trace exists (worker logs not inspected). The frontend shows it via
   `CancelLessonDialog` ("Cancellation blocked."). The rejection happens before any Attendance check. The lesson stayed ACTIVE.
2. **False completion** — the every-minute cron (`worker/index.ts` → `finalizeDueQrAttendance`, `lib/attendance-auto-finalize.ts`)
   selects ACTIVE lessons with an unrevoked QR credential and no session. At QR expiry (end 19:30 + 15 min = 19:45 MYT) it
   **creates** an OPEN session from the 15 Nov Regular's printed QR (aligned to its Replacement) and in the same batch runs
   `finalizeAttendanceStatements`: inserts ABSENT/FINALIZED for every active enrolment, sets lesson COMPLETED, closes session.
   Evidence: identical timestamps on session open/close, record create and lesson update; no scan, no manual activation.
3. **History** shows COMPLETED / 0 Present / 1 Absent because it projects the CLOSED session and its one ABSENT record.

Separate operations, confirmed distinct: cancellation rejection (V3 time guard) ≠ session creation + attendance generation +
lesson completion (one cron transaction) ≠ History projection (read).

## Why Phase 2/3 were not executed (precise blockers)
1. **No supported reschedule path.** V3 `EDIT` requires `status='ACTIVE'` (now COMPLETED) and `before.startTime > now`
   (pointer = 17 Nov 17:30, past) → the same "Historical or started" block. Cancel-and-recreate is also blocked:
   `CANCEL_REPLACEMENT` hits the same guard; `REPLACE` needs an ACTIVE, future Regular source (15 Nov is REPLACED and past).
   The only remaining routes are a code change or direct DB/Zoom writes that bypass the V3 receipts and Zoom occupancy checks (prohibited).
2. **Zoom occurrence unverified.** Occurrence `1794730500000` now sits at a past time. Whether Zoom still lists/patches it is
   unverified (Zoom credentials exist only in the Worker). Moving it may require a fresh occurrence/meeting — a provider decision.
3. **Schema cannot hold both "17 Nov not held" evidence and a 20 Nov attendance on the same lesson.**
   `attendance_sessions_lesson_unique(lesson_instance_id)` and `attendance_sessions_qr_unique(qr_token_hash)`: if `bbc6cffb`
   moves to 20 Nov while keeping its 17 Nov session (CLOSED or VOID), the 20 Nov session INSERT (`ON CONFLICT DO NOTHING`)
   silently never opens. Detaching requires deleting or re-pointing the session (not approved) or a migration (not approved).
   Also: `attendance_records.status` has no "not held" value, and `attendanceCorrectionAudit` only audits `method='QR'` rows, so
   it does not cover this FINALIZED record. `VOID` exists but current code only uses it for empty sessions.

## Related exposure (not verified)
Replacement `e6733792` (21 Nov) has the same shape (printed Regular QR, 22 Nov credential unrevoked). If it is not held, the
same cron path will most likely auto-complete it with Absent at 21 Nov 19:45 MYT.

## Validation status
No source changed; no tests/build run for this note. No DB, Zoom or Calendar writes. Staging UI not checked.

## Decision (user, 2026-11-17): Option B
Move Replacement `bbc6cffb` in place to 20 Nov 2026 17:30–19:30 MYT on its exact Zoom occurrence, after the
auto-created 17 Nov session/records are snapshotted to `audit_logs` and removed.

## Repair mechanism (source)
`repair_unheld_replacement` (`app/api/app/route.ts`, Main Admin only) → `repairUnheldReplacementV3` (`lib/zoom-lifecycle-v3.ts`):
1. Read-only preflight, nothing written on failure: Replacement is COMPLETED and linked to a REPLACED Regular; the V3 pointer
   matches the lesson schedule and current Class mapping; there's no other active Replacement for that Regular; the exact Zoom occurrence still exists at
   its saved time (read with `show_previous_occurrences=true`); the target is in the future and free on the same Zoom account
   (same occupancy rules as recovery); the session is the only one, CLOSED, no note, no all-marked; every record is ABSENT/FINALIZED
   with no check-in; QR never scanned/manually activated.
2. One transaction: audit `unheld-replacement-repair:<lesson>:<session>` (`ATTENDANCE_UNHELD_REPLACEMENT_REPAIR`, full lesson,
   session, records, QR snapshot and per-record correction ABSENT/FINALIZED → REMOVED_NOT_HELD) plus one
   `ATTENDANCE_RECORD_REMOVED_NOT_HELD` audit per record, then delete those records and the session. Lesson stays COMPLETED, so
   the scheduled finalizer cannot recreate them.
3. Standard V3 `EDIT` (receipt, series lock, CAS, single occurrence PATCH on the same account/meeting/link, GET verification,
   sibling check) with the repair marker. That marker allows only a COMPLETED source and a past source start; the target must still be in the future.
   Publish sets the lesson ACTIVE on the new date and updates the booking dates and pointer. No new lesson, meeting, slot or booking.
4. Existing post-edit Google sync step (the teacher has no Calendar connection, so it skips).
Retries with the same body are idempotent.

## Staging runbook (after the reviewed SHA is deployed to Staging)
Re-check before running (read-only SQL): rows above unchanged; lock `zoom-v3-lock:ZOOM_ACCOUNT_2:88384626870` owner null.
In the Staging app, signed in as Main Admin, browser console:
```js
await fetch('/api/app',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
  action:'repair_unheld_replacement',classId:'1722c0b7-544b-4df1-a917-56074d5e9f75',
  occurrenceId:'bbc6cffb-314f-4030-b5cb-46a22de1b9d7',sessionId:'5301b959-1121-4e42-ae46-fbf3140d6ecf',
  operationId:'incident-20261117-bbc6cffb',lessonDate:'2026-11-20',startTime:'17:30',endTime:'19:30',
  reason:'Replacement on 17 Nov 2026 was not held (user-confirmed). Auto-finalized Attendance removed; rescheduled to 20 Nov 2026 17:30-19:30.'})}).then(r=>r.json())
```
Expected: `ok:true`, `providerMeetingId:'88384626870'`, `providerAccountKey:'ZOOM_ACCOUNT_2'`, `attendanceRepair.removedRecords:1`.

## Rollback / recovery
- 409 during preflight: nothing changed.
- Attendance detached but Zoom EDIT blocked (lesson still COMPLETED on 17 Nov): retry the same request, or restore the evidence
  from the audit snapshot (Postgres, Staging only):
  ```sql
  BEGIN;
  INSERT INTO brightpath.attendance_sessions SELECT * FROM jsonb_populate_record(NULL::brightpath.attendance_sessions,
    (SELECT metadata::jsonb->'session' FROM brightpath.audit_logs WHERE id='unheld-replacement-repair:bbc6cffb-314f-4030-b5cb-46a22de1b9d7:5301b959-1121-4e42-ae46-fbf3140d6ecf'));
  INSERT INTO brightpath.attendance_records SELECT * FROM jsonb_populate_recordset(NULL::brightpath.attendance_records,
    (SELECT metadata::jsonb->'records' FROM brightpath.audit_logs WHERE id='unheld-replacement-repair:bbc6cffb-314f-4030-b5cb-46a22de1b9d7:5301b959-1121-4e42-ae46-fbf3140d6ecf'));
  COMMIT;
  ```
- Zoom PATCH response lost/uncertain (receipt `zoom-v3:incident-20261117-bbc6cffb` phase MUTATING): do not issue new Zoom
  writes; GET the meeting, then retry the same request (it only verifies). The series lock stays held until it is reconciled.
- After success: the lesson is a normal future Replacement; any further change uses the normal Edit/Cancel UI.

## Change impact (docs/qa/change-impact-map.md)
QA families: LES (Replacement lifecycle/linkage), ZM (same account + meeting occurrence PATCH, occupancy), HIS (History no longer
shows 17 Nov COMPLETED/Absent), QR (credential alignment, finalizer exclusion of COMPLETED), RPT (this Class's attendance counts
lose one false Absent), TIM (Timetable/Zoom Schedule show 20 Nov), RF (cross-view refresh after save).
CAL evaluated, not applicable: the teacher has no Google Calendar connection and no `lesson_calendar_links` rows exist.

## QR credential review (PR339 follow-up, read-only Staging evidence)
Credential (PK `lesson_instance_id` = 15 Nov Regular `regular:1722c0b7-…:2026-11-15`):
`active_lesson_instance_id` = `bbc6cffb`, `revision` 0, `revoked` 0, `qr_expires_at` / `duration_minutes` / `first_check_in_at` /
`manual_activated_at` / `manual_cutoff_at` null, `lock_version` 0. The 17 Nov session's `qr_token_hash` and access code equal the
credential's (it is the printed Regular QR, aligned to the Replacement by the finalizer). No QR reset audits exist.

`lesson_instances.qr_revision` is bumped by the live trigger `lesson_qr_revision` → `invalidate_lesson_qr_revision()`
(drizzle-postgres/0023) whenever status/date/time/teacher/slot/linkage change: 15 Nov Regular 0→1 (REPLACED, 14 Nov);
`bbc6` created at 0, aligned at 0, then 1 when the finalizer set COMPLETED.

Effect of the repair (traced in source, proven by `tests/unheld-replacement-qr-flow.test.mjs`):
- The V3 EDIT changes date/time/status, so `bbc6.qr_revision` becomes 2 while the credential stays at revision 0 → active `bbc6`.
- Old printed token: `/api/qr` GET/POST return **410** (`credential_revision !== qr_revision`); every check-in write guard
  requires `q.revision = li.qr_revision`; no re-alignment (credential already targets `bbc6`). No session can be created.
- Finalizer: the no-session path requires `q.revision = li.qr_revision`, so the stale credential cannot auto-create/finalize a
  20 Nov session; the 15 Nov Regular is REPLACED and never selected (`li.status='ACTIVE'`). One session per lesson stays enforced.
- Start QR / Download for 20 Nov → `issueLessonQr` upsert (same target, revision differs) rotates a **new token/access code** at the
  current revision; Start QR opens one OPEN session with the new hash; Student check-in via `/api/qr` records PRESENT/QR; the old
  token then returns **404**.
This is the existing rotation rule after any lesson edit; no QR architecture change. The repair preflight now additionally
refuses if the credential is not owned by the exact original Regular (or the Replacement), or has an expiry/manual cutoff.

**Operational note:** the 15 Nov printed QR will not work on 20 Nov. The Teacher must use Start QR (or Download QR) for the
20 Nov Replacement, which issues the fresh QR. Without that, no Attendance is opened and the finalizer will not auto-finalize it.

## Repair outcome (executed by Main Admin on Staging, 2026-11-17 13:27 UTC / 21:27 MYT)
Read-only Staging verification on 2026-11-17 21:36 MYT (Supabase `xuudylagbzxigkovxdpd`, schema `brightpath`):
- Replacement `bbc6cffb-314f-4030-b5cb-46a22de1b9d7` (same ID): REPLACEMENT / ACTIVE / **2026-11-20 17:30–19:30**, slot `05304ae5-…`,
  teacher `cb74f0ff-…`, `replaces_lesson_id` = 15 Nov Regular, `original_occurrence_date` 2026-11-15, `qr_revision` 2.
- 15 Nov Regular: REPLACED, unchanged; exactly 1 non-cancelled Replacement for it. 21 Nov Replacement and 22 Nov Regular unchanged.
- Session `5301b959-…` and record `437f1e57-…`: 0 rows in operational tables. No session on the Replacement yet.
- Evidence: `unheld-replacement-repair:bbc6cffb-…:5301b959-…` (`ATTENDANCE_UNHELD_REPLACEMENT_REPAIR`, phase RESCHEDULED, actor
  `af32718c-…` Main Admin, full session + 1 record ABSENT/FINALIZED snapshot); `unheld-replacement-record:437f1e57-…`
  (`ATTENDANCE_RECORD_REMOVED_NOT_HELD`, original ABSENT).
- Zoom: receipt `zoom-v3:incident-20261117-bbc6cffb` EDIT **PUBLISHED**, `verifiedOccurrenceId` 1794730500000 on ZOOM_ACCOUNT_2 /
  88384626870 (written only after the runner's provider GET matched the new time); pointer schedule 2026-11-20T17:30+08:00 / 120;
  series lock released; booking `994bbce8-…` BOOKED 20 Nov 17:30–19:30, same account/meeting. A fresh Zoom API read was **not**
  repeated from this environment (no Zoom credential here).
- QR: credential (owner 15 Nov Regular) active → `bbc6`, revision 0 vs lesson revision 2 (stale by design); the QR identity SQL
  resolves `bbc6` → 15 Nov Regular, lesson ACTIVE, class ACTIVE, no session, so Start/Download QR is eligible and will rotate a fresh
  token. Actual QR issuance / session opening on Staging: **NOT RUN** (would write data); proven by the removed end-to-end tests.
- Google Calendar: no links, teacher not connected; nothing changed.

## Cleanup (PR A)
The one-time repair API (`repair_unheld_replacement`, `repairUnheldReplacementV3` and its V3 exceptions) was removed after the
successful execution. Branch `claude/remove-unheld-replacement-repair` from `origin/main` `ecc8b90`. Source files restored
byte-identical to pre-repair `aae4044`; audit evidence in Staging and this report are retained.
Cleanup commit `50b08ac`, Draft PR https://github.com/longshao200/brightpath-attendance/pull/341 (not merged, not deployed).
