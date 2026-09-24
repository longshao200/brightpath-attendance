# Google Calendar sync — Phase 2A

Phase 2A mirrors individual `REGULAR` and `EXTRA` lesson instances to the
assigned Teacher's connected Google Calendar. BrightPath remains authoritative;
Google failures never roll back a saved lesson. Replacement, cancelled, and
recurring-series synchronization are deliberately excluded.

## Lifecycle

- A newly materialized Regular lesson or newly scheduled Extra lesson invokes a
  best-effort server-side sync after the BrightPath database write commits.
- A unique `(lesson_instance_id, provider)` reservation prevents concurrent
  requests from creating duplicate Google events.
- A link with a Google event ID is updated with `PATCH`; a link is never matched
  by its title.
- Future mapped lessons are reconciled when their Class name or subject changes.
- Disconnected Teachers are skipped without creating a failed link. Main Admin
  actions look up the connection using the lesson's assigned `teacher_id`.

## Event data

Events use `Asia/Kuala_Lumpur`, contain only Class name, Subject, lesson Type,
and BrightPath IDs in private extended properties. No Student data is sent.
Overnight lessons use the following local calendar date for the end time.

## Failures and retry

Token refresh and Google Events API failures produce a safe error code on the
link and `FAILED` status. The application response contains only `SYNCED`,
`FAILED`, or `SKIPPED` plus a safe user message; it never contains tokens or raw
Google errors. A later explicit sync attempt may atomically claim a failed link.
Google HTTP failures retain only a numeric status and a validated provider
reason token for Worker diagnostics. `insufficientPermissions` is stored as
`GOOGLE_SCOPE_REQUIRED`, and `accessNotConfigured` as
`GOOGLE_CALENDAR_API_DISABLED`; neither record contains response text or
credentials. A Teacher with `GOOGLE_SCOPE_REQUIRED` must reconnect through
Settings to grant the configured `calendar.events` scope.

## Deferred behavior

- Phase 2A does not delete Google events. If an Extra lesson is permanently
  removed, its Google event and mapping must be retained for Phase 2B
  reconciliation rather than risking an unsafe partial delete. There is no
  standalone permanent Extra deletion flow today. Permanent Class deletion is
  blocked when Calendar mappings exist so it cannot orphan Google events or
  discard the data required for later cleanup.
- There is no automatic historical or future mass backfill. A future manual
  **Sync future lessons** operation should require an explicit date range,
  preview counts by Teacher, create missing concrete lesson instances in a
  transaction, enqueue bounded idempotent sync attempts, and report aggregate
  results. It must not scan or create events without operator confirmation.

## Staging migration with history drift

Apply only `drizzle-postgres/0005_google_calendar_lesson_links.sql` directly to
staging after reviewing it. Do not replay the historical migration chain. The
D1 parity migration is `drizzle/0004_google_calendar_lesson_links.sql`.
