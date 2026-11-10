# Replacement / Extra Lesson Platform Override (Design Rev 3 — implemented)

Status: **implemented on a task branch; Draft PR only.** Not merged, not deployed, no staging migration run.
Baseline: `origin/main` `7324451627d282fe3c5e92948b7a56d3ef79d62e`.
Notion Project Brain: **not readable from the implementing session** (the Notion connector failed to connect). Rules
below come from the user's confirmed decisions in the task conversation and the repository's documented Zoom lifecycle
rules (`docs/qa/zoom-regular-soft-cancel/README.md`, `docs/qa/zoom-replacement-occurrence/README.md`,
`docs/zoom-replacement-original-cleanup.md`, `lib/zoom-lifecycle-v3.ts`). **Notion writeback is pending.**

Labels: **[CONFIRMED]** user decision · **[EXISTING]** behaviour on main · **[IMPLEMENTED]** this change ·
**[RESOLVED]** technical question resolved against an existing approved rule · **[OPEN]** still needs a decision.

---

## 0. Confirmed decisions [CONFIRMED]

| ID | Decision |
|---|---|
| D1 | Zoom Regular → non-Zoom Replacement: keep the original Zoom Meeting ID and account mapping; no Zoom DELETE, PATCH or other modification; mark only the exact original Regular REPLACED in BrightPath; create one separate non-Zoom Replacement lesson. |
| D2 | For D1, release the original time in BrightPath Zoom occupancy so other Zoom bookings may use it. The original meeting stays in Zoom on purpose. |
| D3 | For D1, removing the Replacement restores the original Regular and its existing Zoom mapping without creating a new meeting. |
| D4 | Non-Zoom Regular → Zoom Replacement: new Zoom Meeting ID through the existing Zoom Request and Main Admin approval workflow. |
| D5 | Extra → Zoom: new Zoom Meeting ID through the same request/approval workflow. |
| D6 | Zoom → Zoom Replacement: keep the existing specific-occurrence workflow. |
| D7 | UI: keep the Schedule Lesson modal and both entry points (Add Schedule; Cancel Lesson → Replacement); Platform replaces Reason; "Zoom Slot Request" beside Zoom; Other prefills the saved Platform name and allows a lesson-specific override; no wizard and no information cards. |
| D8 | Google Calendar: keep existing behaviour unless a change is necessary and approved. |
| D9 | Default Platform: Replacement → the exact original Regular's effective Platform; Extra → the Class / Weekly Slot effective Platform; the Teacher may override per lesson; **no Teacher default-platform setting**. |
| D10 | Never bypass approval; never physically delete lessons or Attendance; a one-off Replacement never creates a Weekly Slot; preserve exact `replaces_lesson_id`, Attendance Sessions and unrelated occurrences. |

## 1. Technical questions resolved against existing approved rules [RESOLVED]

| Question | Resolution | Source of the rule |
|---|---|---|
| T1 Remove when the released time was booked on the same account | **Blocked entirely; nothing changes** (`ZOOM_SOFT_REPLACEMENT_TIME_BUSY`). Resolve the other booking, then retry. | Soft Restore / Cancel Replacement occupancy guard `recoveryTimeBusy` (`lib/zoom-lifecycle-v3.ts`): "Resolve the conflicting BrightPath booking before restoring it." |
| T2 Provider access during D1/D3 | **Read-only GET** verification of the exact account/meeting/host/occurrence; zero POST/PATCH/DELETE. | Soft Cancel / Soft Restore: "Read-only verification: neither Soft Cancel nor its Restore may mutate Zoom." |
| T3 Zoom original without a valid mapping | **Blocked** (`ZOOM_SOFT_REPLACEMENT_BLOCKED`); no lesson change. | V3 `resolve()` blocks missing/ambiguous mappings. |
| T4 B1 approval when the source became ineligible after the meeting was created | **Existing standby rule kept**: the meeting stays on the PENDING request (`provider_status=FAILED`), publication is refused, retry is idempotent. | `docs/zoom-replacement-original-cleanup.md` (standby provider ID retained). |
| T5 Non-Zoom Classes in Zoom Schedule | Board rows stay Zoom-only. The request form's Class list also offers ACTIVE Classes in the user's team (`requestClasses`); approved lessons appear on the board. | Needed for D4/D5; permission scope unchanged (team + `zoom_scheduling_enabled` + Main Admin approval). |
| T6 Deploy ordering | Migration first; code assumes the columns. | Existing migration practice. |
| Original no longer eligible at Remove (ended, slot/mapping/occurrence changed) | Replacement is cancelled; original stays REPLACED with `originalRestoreStatus=BLOCKED` (or `NOT_RESTORED` when ended); no meeting is created; **Restore on the original retries** the same no-write recovery. | Existing Zoom Replacement partial-recovery contract (`recoverZoomReplacementSource`), and the existing rule that ended lessons stay historical. |
| Restore of a removed D1 Replacement | **Refused** (`SOFT_REPLACEMENT_RESTORE_UNSUPPORTED`); create a new Replacement. | Existing rule: removed Zoom Replacement / Extra require a new booking. |

## 2. Architecture

```mermaid
flowchart TD
  CD[Class Detail] --> AS[Add Schedule] --> SLM
  CD --> CL[Cancel Lesson → Create Replacement] --> SLM[Schedule Lesson modal<br/>Platform replaces Reason]
  SLM -->|Zoom · Zoom Slot Request| ZR[Existing Request Zoom Slot form<br/>prefilled Teacher / date / time / source]
  SLM -->|Meet / Teams / Other| SL[schedule_lesson]
  ZR --> SUB[submit: team + zoom_scheduling_enabled + occupancy]
  SUB -->|Teacher| P[PENDING · no Zoom call] --> AP[Main Admin approve]
  SUB -->|Main Admin| AP
  AP -->|source Zoom (D6)| OCC[Existing occurrence PATCH / cross-account workflow]
  AP -->|source non-Zoom (D4) / Extra (D5)| NEW[One new one-off meeting · no source cleanup]
  SL -->|original Zoom (D1)| SOFT[createZoomSoftReplacement<br/>read-only GET · series lock · original REPLACED]
  SL -->|otherwise| NORM[Existing insert + lesson platform]
```

### Routing table [IMPLEMENTED]

| # | Lesson | Original | Selected | Route | Zoom provider writes | Occupancy |
|---|---|---|---|---|---|---|
| A1 | Replacement | Zoom | Zoom | Existing request → approval | Existing (same account PATCH; cross account POST + exact DELETE) | Existing |
| A2 | Replacement | Zoom | Meet/Teams/Other | `schedule_lesson` → `createZoomSoftReplacement` | **0** (GET only) | Original time released; Replacement holds no account |
| B1 | Replacement | non-Zoom | Zoom | Request → approval | **1 POST** (new meeting), no PATCH/DELETE | New meeting on its account |
| B2 | Replacement | non-Zoom | non-Zoom | `schedule_lesson` | 0 | n/a |
| C1 | Extra | — | Zoom | Request → approval (any ACTIVE Class in team) | 1 POST | New meeting on its account |
| C2 | Extra | — | Meet/Teams/Other | `schedule_lesson` (also for Zoom Classes) | 0 | n/a |

`schedule_lesson` refuses `platformType=ZOOM` (`ZOOM_BOOKING_REQUIRED`). Clients that send no Platform keep the previous rules.

## 3. Data model [IMPLEMENTED]

- `lesson_instances.platform_type` (nullable; ZOOM/GOOGLE_MEET/MICROSOFT_TEAMS/OTHER) and `platform_other_name` (only with OTHER, non-blank).
- `zoom_booking_requests.original_platform_type` (nullable) — the source's effective Platform frozen at submit; approval uses it to choose A1 vs B1.
- NULL = inherit. Regular lessons never store a value; no backfill; historical rows unchanged.
- Migrations: SQLite/D1 `drizzle/0027_lesson_platform_override.sql` (ADD COLUMN + validation triggers);
  PostgreSQL `drizzle-postgres/0032_lesson_platform_override.sql` (ADD COLUMN + CHECK `NOT VALID` then `VALIDATE`). Journals updated.
- Drizzle schemas updated; Class recovery snapshot restore (`lib/recovery.ts`) and system backup column list (`lib/system-recovery.ts`)
  carry the new columns (older backups restore them as NULL).
- A2 linkage receipt: `audit_logs` id `zoom-soft-replace:<replacementId>`, action `ZOOM_SOFT_REPLACE`, entity = original lesson, metadata
  `{phase ACTIVE|REPLACEMENT_CANCELLED|RESTORED|HISTORICAL, replacementId, originalLessonId, classId, classSlotId, resource{account,meetingId,hostId,occurrenceId}, schedule, platformType, platformOtherName}`.

### Shared resolver — `lib/lesson-platform.mjs`
`COALESCE(li.platform_type, ws.platform_type, c.platform_type)`; Other name from the lesson when it has an override, else slot/class.
JS mirror `effectiveLessonPlatform`, form default `defaultScheduleLessonPlatform` (D9), request parser `requestedLessonPlatform`.
Used by the main lesson projection, `schedule_lesson`, Cancel/Restore Zoom checks, edit-lesson Zoom check, Zoom Schedule lesson list and
non-Zoom source eligibility. `isZoomSourceReplacement` keeps the legacy Zoom-source rule for rows without an override and excludes A2/B1.

## 4. Provider lifecycle [IMPLEMENTED]

**A2 create** — guards: exact ACTIVE Zoom Regular, not ended, no OPEN/CLOSED session, no live Replacement, no PENDING/BOOKED Zoom
Replacement request for that source, Teacher active in team. Read-only identity verification (V3 `resolve` + `captureZoomOccurrence`),
V3 series lock, then one batch: original → REPLACED (guarded by the current mapping predicate), Replacement insert (lesson platform, same
`class_slot_id`, exact `replaces_lesson_id`), receipt, `LESSON_SCHEDULED` audit (`zoomProviderMutation: NONE`).

**A2 remove** — Replacement guards (not ended, no session), Calendar cleanup of the Replacement's own event first (existing order), then:
occupancy check → read-only verification → series lock → occupancy re-check → one batch: Replacement CANCELLED, original ACTIVE (same ID;
guarded by slot, mapping, Attendance and no competing Replacement), receipt RESTORED, `REPLACEMENT_SOURCE_RESTORED` audit. Original
re-enters occupancy. Outcomes per §1.

**B1 / C1** — Teacher submit is PENDING with no provider call. Approval (or Main Admin direct create) uses the existing durable one-off
creation (`createOrVerifyZoomBookingMeeting`), then a guarded publication: original REPLACED and Replacement inserted only together
(Attendance, competing Replacement and Teaching Team guards on both statements); booking BOOKED only when the lesson exists. Cancelling a B1
Replacement uses the existing non-Zoom path: the new meeting is removed and the exact original reactivated.

## 5. Occupancy [IMPLEMENTED]
- Release is the existing rule: REPLACED is non-operational (`lib/zoom-account-occupancy.mjs`), and REPLACED rows leave the Zoom Schedule
  board. `providerReservations` stays empty, as for Soft Cancel.
- A2 Replacements have no booking, so they occupy no account and are excluded from Zoom Schedule lessons.
- Restore re-checks with `zoomOccurrenceTimeBusy` (refactored out of `recoveryTimeBusy`, same SQL), including virtual weekly occurrences and PENDING/BOOKED requests.

## 6. Google Calendar [CONFIRMED D8 — unchanged]
Event body still has no platform. A2 uses the same deferred sequence as any non-Zoom Replacement (delete the original's owned future event,
then sync the Replacement when "Sync to Google Calendar" is on). Remove re-syncs the original via `deferLifecycleCalendarSync`. B1/C1 sync
at approval as before. Ownership, `lesson_calendar_links`, recipients and preferences unchanged.

## 7. UI [IMPLEMENTED]
- Schedule Lesson modal: Reason removed; **Platform** select (Zoom with "Zoom Slot Request" tag, Google Meet, Microsoft Teams, Other);
  **Platform name** only for Other, prefilled from the saved slot/class name, editable for this lesson only. Default follows D9 and keeps
  following the Lesson Type / Original until the user changes it. Zoom disabled for Teachers without Zoom Schedule access.
- Zoom selected → button "Request Zoom Slot" → existing Zoom Schedule request drawer prefilled (Class, Teacher, source, date, time, Calendar).
- Add Schedule and Cancel → Replacement open this modal for all Classes (Zoom Classes no longer jump straight to Zoom Schedule).
- Class Detail / Timetable / Dashboard use the projected effective Platform (`platform_type`, `platform_other_name`, plus `lesson_platform_type`
  and `zoom_soft_replacement`). A removed A2 Replacement offers only "Retry original Regular recovery" while its original is still REPLACED.
- A2 creation notice: "The original Zoom meeting stays scheduled in Zoom; its time is released in BrightPath."

## 8. Permissions
Unchanged boundaries, enforced on the server: Class access + exact lesson access (Teachers need access to both Replacement and original for
A2 Remove); selected Teacher must be an ACTIVE team member; Zoom requests need team membership and `zoom_scheduling_enabled`; approval is Main
Admin only; no path writes Class or Weekly Slot rows.

## 9. Acceptance coverage (automated, `tests/lesson-platform-override.test.mjs`, SQLite + PGlite, mocked Zoom)
A2 for Meet/Teams/Other (zero provider writes, meeting + mappings byte-identical, occupancy released then re-occupied, projections, no Weekly
Slot, siblings and Attendance unchanged, idempotent Remove) · Remove blocked by same-account booking then retried · drift (occurrence/host/
mapping) → partial + retry · transport failure → nothing changes · create refused for pending request / Attendance / unverifiable original ·
Zoom/invalid Platform refused · C2 on a Zoom Class · Other name override · SQLite trigger / PG CHECK · resolver defaults · B1 Teacher request
(no calls) → approval one POST, retry no duplicate, source reservation, Teacher cannot approve, Remove restores · C1 request and direct create ·
B1 Main Admin direct · A1 preserved (one PATCH, PATCH back on Remove) · B2 · recovery snapshot keeps overrides.

## 10. Remaining items [OPEN]
- Real Zoom / Google staging QA (ChatGPT Work): BLOCKED until an authorized staging migration + deploy of the PR SHA.
- Notion writeback of decisions D1–D10, §1 resolutions and QA evidence: pending (connector unavailable).
- Teacher users without Zoom Schedule access can no longer pick Zoom in the modal; they choose another Platform (previously Add Schedule on a Zoom Class showed an access error).
