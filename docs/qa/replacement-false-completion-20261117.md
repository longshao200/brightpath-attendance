# Incident: 17 Nov 2026 Replacement auto-completed as Absent (read-only investigation)

Status: **Phase 1 complete. Phase 2/3 STOPPED before any mutation. Decision required.**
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
