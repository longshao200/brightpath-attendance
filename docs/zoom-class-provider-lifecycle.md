# Zoom Class provider lifecycle

Date: 3 October 2026. Scope: staging source only. No deployment, credential, Cloudflare configuration, database schema, or migration change was made.

## Root cause and previous flow

At the start of this audit, `add_class` already saved the Class and materialized its Regular lessons before calling `createZoomMeeting` once. It requested meeting type 8, the Class start time, weekly recurrence type 2, the derived Zoom weekday, interval 1, and `Asia/Kuala_Lumpur`. It persisted one mapping and edits updated that exact meeting ID. The defect was the unsupported recurrence ending field and the absence of response verification, not a five-meeting fan-out.

## New creation and source-of-truth flow

The flow is: save the authoritative BrightPath Class → materialize its Regular lessons → request provider setup → create one type-8 weekly Zoom meeting with 50 occurrences → GET that exact meeting ID → validate its recurrence and next five weekly Malaysia dates → persist the returned meeting and host identifiers in `zoom_class_mappings` → return an explicit `CREATED` or `FAILED` status.

## Recurrence incident (October 2026)

The former request sent `end_type: 3`. Zoom's meeting recurrence API does not define `end_type`; it defines mutually exclusive `end_times` or `end_date_time`, and `end_times` defaults to one. Zoom could therefore accept the POST while materializing only one occurrence. The fixed request is a type-8 fixed-time meeting in `Asia/Kuala_Lumpur`, with recurrence `{ type: 2, repeat_interval: 1, weekly_days: <1..7>, end_times: 50 }`. BrightPath does not create one provider meeting per lesson.

A POST or PATCH success is not sufficient. BrightPath immediately GETs `/meetings/{exactMeetingId}` and requires type 8, weekly interval 1, the matching weekday, Malaysia timezone, and at least the next five expected weekly dates in `occurrences`. An invalid projection is compensated after create and reported as setup failure.

## Provider deletion reconciliation

The integration previously had outbound create/update/delete only. No webhook, poller, page-load verification, or manual exact-ID health check existed, so deletion in Zoom could not change database state. The fix adds a deliberately explicit **Check Zoom status** action in Class Detail. It performs one GET for the stored exact meeting ID; it never searches by topic or schedule and normal application/Zoom Schedule loading remains provider-read-free.

A provider 404/Zoom code 3001 retains the mapping and Class, changes `reconciliation_state` to `PROVIDER_MISSING`, and shows **Zoom meeting missing** plus **Recreate Zoom Meeting**. Recreation creates and verifies one replacement recurring meeting, then updates the existing mapping row to its new exact ID. The Class identity, lessons, attendance, and history are untouched. Repeated retries update a healthy mapped meeting instead of creating another. Archive and permanent-delete cleanup remain separate intentional lifecycle operations.

No migration is needed: `reconciliation_state` is an existing PostgreSQL text column and the existing mapping row can represent the missing provider projection. The local schema's TypeScript enum was extended for parity only.

The meeting uses the BrightPath Class name and subject, start date, local start/end times, derived duration, weekly day, and `Asia/Kuala_Lumpur`. It is one recurring provider meeting per Regular Class, not one meeting per materialized lesson. BrightPath remains authoritative; Zoom Schedule cards continue to read BrightPath classes and lessons without live provider calls.

Creating a BrightPath Class from an already-existing Zoom meeting is intentionally exempt from automatic provider creation. Import passes a Main-Admin-only skip flag, creates the BrightPath Class, and then links the selected existing Zoom identity. This prevents the import workflow from creating a duplicate meeting.

## Mapping, retry, and edits

Before provider creation, reconciliation checks `zoom_class_mappings` by Class identity. If a linked mapping exists, it updates that meeting instead of creating another. A mapping is inserted only after Zoom confirms creation. If mapping persistence fails, BrightPath attempts to delete the just-created provider meeting as compensation.

Class creation and edits are committed before provider work. Provider failure therefore never rolls back BrightPath. An unmapped Zoom Class, or a mapping marked `SCHEDULE_MISMATCH` after a failed update, is displayed as **Setup failed** in Class Detail with **Retry Zoom setup**. Retry uses the same reconciliation path: it updates a mapped meeting or creates and maps one meeting when no mapping exists. A successful retry clears the attention state.

Editing name, subject, date, weekday, or time updates the existing recurring meeting. Provider failure retains the BrightPath edit and marks the mapping as needing attention using the existing reconciliation state; no schema extension was required.

## Archive, permanent removal, and restore

- **Archive:** BrightPath archives first. It then deletes the mapped Zoom meeting. The mapping is deleted only after Zoom deletion succeeds or Zoom confirms the meeting is already absent. A provider failure leaves the mapping for a safe retry and returns a warning.
- **Restore:** BrightPath restores first and reconciles. If an existing mapping remains, the same meeting is updated. If archive removed the meeting and mapping, exactly one recurring meeting is recreated and mapped.
- **Permanent removal:** A recovery snapshot is created first. The mapped Zoom meeting must be deleted (or already absent) before destructive BrightPath deletion proceeds. If Zoom cleanup fails, permanent removal stops and the Class remains. The existing database batch then removes the mapping and Class dependencies.

Extra and Replacement lessons remain on their existing lesson-level booking/approval path. This change does not turn them into recurring provider meetings.

## Zoom Schedule card identity

Cards now render `Class Name · Subject` on one truncating line, followed by time and the existing lesson type/status line. The title attribute preserves the complete identity for narrow cards, and the detail drawer shows Class Name and Subject on separate, untruncated lines. Regular projections, materialized Extra/Replacement lessons, and pending/booked rows already receive `classes.subject` from the database, so no Zoom topic derivation or provider read is needed.

This matches the Timetable information model, which already presents Class Name, Subject, time, and lesson state.

## Remaining risks and intentional omissions

- Host selection uses the existing active Zoom-user ordering because BrightPath has no Teacher-to-Zoom-host mapping. The selected provider host is persisted and reused once a mapping exists.
- External provider creation and database mapping cannot form one atomic transaction. The implementation checks persistent mappings before creation and compensates by deleting a newly created meeting if mapping persistence fails. A database uniqueness constraint on `class_id` would further harden simultaneous retries, but no schema change or migration was introduced under this task's constraints.
- Archive deletion is intentional and tested; it does not preserve the old provider meeting for later reuse. Restore recreates once when archive cleanup succeeded.
- Normal navigation and Zoom Schedule rendering remain database-only. Provider calls were added only to Class create/edit/retry/archive/restore/permanent-remove operations and the pre-existing explicit Import/diagnostic operations.
