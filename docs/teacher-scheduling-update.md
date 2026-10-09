# Teacher scheduling update

> Historical latency/preferences notes. For current permissions, explicit lesson teachers, recipient ownership, OFF cleanup and migration dependencies, follow [Shared Class operations](shared-class-operations.md). Its rules supersede the older ownership/retained-event statements below.

## Calendar ownership and latency

BrightPath remains authoritative. Class creation/edit persists the Class and materializes the bounded eight-week Regular window before responding, but Google requests run through the existing `syncLessonToGoogle` reconciliation under `waitUntil`. Extra lessons use the same reconciler after their database insert. Google failures therefore cannot roll back the scheduling write, and deterministic event IDs plus `lesson_calendar_links` retain retry idempotency.

The measured code-path test models eight sequential 50 ms provider calls: awaiting them costs about 400 ms while dispatching the background operation returns in under 150 ms. This isolates the confirmed structural latency cause—serial provider work on the response path—without claiming a staging or production SLA. Database and materialization durations remain visible through `brightpath_operation_timing`; provider completion is separately logged as `brightpath_deferred_calendar_sync`.

The same core response path is roster-independent, including Classes with 30+ Students. Calendar-off writes schedule no provider work. Calendar-on writes return `PENDING`; completion is summarized rather than producing per-occurrence notifications.

## Persistent intent

`teacher_calendar_connections.calendar_sync_default_enabled` is the default for new operations. It defaults **on** for existing connections to preserve established behavior. `classes.calendar_sync_enabled` controls future Regular reconciliation, and `lesson_instances.calendar_sync_enabled` records the Extra lesson choice. The reconciler and rolling-window maintenance both enforce these fields, so retries and cron do not override an opt-out.

Turning a Class off stops future automatic reconciliation. Existing mapped Google events are intentionally retained: this release performs no broad destructive cleanup and never changes completed historical lessons.

## Platform compatibility

Classes store a structured `platform_type` and nullable `platform_other_name`. The legacy `location` column remains in place. Migration `0006` maps obvious Zoom, Google Meet, and Teams spellings; every unknown non-empty value becomes `OTHER` with its exact trimmed legacy text. No legacy column is dropped.

## Rollout

1. Back up and inspect the staging schema/migration journal.
2. Apply only `drizzle-postgres/0006_teacher_scheduling_preferences.sql` manually; do not replay the historical chain.
3. deploy the application to staging (not production), then smoke-test real Teacher login, Settings, Add/Edit Class, Extra lesson, and Calendar-off behavior.
4. Observe `brightpath_operation_timing` separately from deferred Calendar logs and retry failed mappings through the existing idempotent reconciliation path.
