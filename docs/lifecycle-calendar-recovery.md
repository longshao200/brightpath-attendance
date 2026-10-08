# Lifecycle and Calendar recovery

## Calendar lifecycle

Replacement lessons persist their own `calendar_sync_enabled` intent. The scheduling control is shown only when the assigned Teacher has a Google connection and defaults to that connection's “Automatically sync new lessons” preference. BrightPath saves the replacement first. It then deletes the mapped original occurrence and, only when opted in, sends the replacement through the existing idempotent `syncLessonToGoogle()` path. Calendar errors never roll back the lesson.

Class Detail uses server-derived operational states:

- **Calendar Off** — the Class preference is disabled.
- **Calendar Not Connected** — intent is enabled but the assigned Teacher has no connection.
- **Sync Issue** — a relevant future active lesson has a failed mapping.
- **Syncing** — a relevant future active, opted-in lesson has no mapping or a pending mapping.
- **Calendar On** — connection and intent are enabled with no pending or failed future occurrence.

## Permanent deletion

A permanent Class or Student deletion is allowed only after its immutable recovery snapshot is durably inserted. A failed snapshot blocks deletion; a failed database deletion marks that snapshot `DELETE_FAILED`.

New Class removals use snapshot version 3. The original Class, Weekly Slots, Teaching Team, lesson instances, Attendance Sessions and records remain in place as a hidden recovery anchor. This preserves all foreign keys, actual-Teacher attribution, Lesson Notes, roster/name snapshots and check-in provenance. The anchor is hidden from Archived Classes and blocked by Class lifecycle authorization. Enrolments and provider mappings follow the existing cleanup path. The snapshot becomes `AVAILABLE` in the same transaction that hides the Class; failed provider cleanup cannot hide it. Even Classes initially without Attendance retain their graph, because a session can start or finalize while provider cleanup is in flight.

For Classes, cleanup targets only BrightPath-owned links in `lesson_calendar_links` for non-completed occurrences on or after the current date. It covers Regular, Extra, and Replacement lessons. Past/completed and unrelated Calendar events are not queried or deleted. Provider failures are reduced to safe statuses (`SUCCESS`, `PARTIAL`, `FAILED`, or `NOT_REQUIRED`) and do not prevent the authoritative BrightPath deletion. No credentials or raw provider responses enter snapshots.

## Snapshot and restore

Class snapshots contain the Class row, current/historical enrolment relationship rows, future uncompleted lesson instances, relevant future mapping identifiers and statuses, and Attendance Session references. Version 3 restores access to the retained graph without inserting or altering Attendance rows. Future occurrence collision checks include Weekly Slot identity, allowing same-date sibling Slots. Older snapshots that contain only references report that deleted Attendance cannot be recovered from those IDs; a verified system recovery point is needed. No history is manufactured. Student snapshots contain the profile, enrolment relationships, and historical Attendance record references.

Main Admin is enforced server-side for listing, inspecting, and restoring snapshots. Teachers cannot call the Recovery Center API, including while a Main Admin is in Teacher View. Restore claims a snapshot before work, reuses the original ID, and refuses collisions. It restores valid relationships idempotently, skips missing Students/Classes with warnings, restores a Class without a missing Teacher, and skips conflicting lesson occurrences. Old Google event IDs are never restored; enabled Classes report reconciliation pending for a later best-effort sync.

Snapshots expire 90 days after deletion. The UI lists only unexpired items and displays the expiry. Automatic purge is intentionally deferred until a tested scheduled purge is available. Snapshot JSON is never editable; only controlled restore and cleanup metadata changes.

Version 3 anchors remain hidden after expiry. A future purge must preserve durable removal state and finalized history; deleting the removal marker alone would expose the anchor as an Archived Class.

Archive/Remove and normal Restore remain unchanged and separate from Permanent Delete and Recovery Center Restore.
