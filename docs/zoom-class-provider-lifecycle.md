# Zoom Class provider lifecycle

Date: 3 October 2026. Scope: staging source only. No deployment, credential, Cloudflare configuration, database schema, or migration change was made.

## Root cause and previous flow

`add_class` normalized `platformType=ZOOM` and persisted it only as BrightPath Class metadata. It materialized BrightPath Regular lesson rows and optionally synchronized Google Calendar, but never called `createZoomMeeting`. Consequently, the database-driven Zoom Schedule correctly displayed the Class even though the connected Zoom account had no meeting.

The previous flow was: save Class → materialize BrightPath lessons → return success. Zoom was not part of the flow.

## New creation and source-of-truth flow

The new flow is: save the authoritative BrightPath Class → materialize its Regular lessons → request provider setup → create one type-8 weekly Zoom meeting → persist the returned meeting and host identifiers in `zoom_class_mappings` → return an explicit `CREATED` or `FAILED` status.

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
