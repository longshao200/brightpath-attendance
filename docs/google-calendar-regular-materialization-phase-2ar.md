# Google Calendar Phase 2A-R — Regular occurrence materialization

BrightPath Classes are recurrence rules, while Google mapping requires stable
lesson IDs. Phase 2A-R materializes the current Malaysia date through the next
56 calendar days (eight weeks) into individual Regular `lesson_instances`.

## Add and edit behavior

Class creation commits first, then materializes missing Regular rows and invokes
the existing `syncLessonToGoogle()` engine. A disconnected Teacher still gets
the rows; Google is skipped. Class editing compares the updated recurrence rule
with future active Regular rows, updates retained dates, creates newly valid
dates, and marks safely removed dates cancelled only after any mapped future
Google event is removed. Past rows, completed rows, and CLOSED Attendance are
never changed.

Teacher reassignment deletes a mapped future Regular event using the previous
Teacher's connection before changing the occurrence owner. If the old event
cannot be safely removed, that occurrence keeps its previous Teacher and the
response reports a partial Calendar failure. This prevents writing an update to
the previous Teacher's calendar with credentials belonging to the new Teacher.

## Idempotency and uniqueness

No database unique index is added because staging data has not been audited for
historical `(class_id, REGULAR, lesson_date)` duplicates. The helper first
reuses an existing row, inserts through `WHERE NOT EXISTS`, and uses the stable
ID `regular:<class_id>:<lesson_date>` so concurrent creators converge on the
same primary key. A future constraint migration should be considered only after
a duplicate audit and cleanup plan.

## Rolling maintenance

The existing staging cron randomly samples at most 10 active Classes per run so
larger installations make progress without always selecting the same prefix. It
materializes only the eight-week window and sends only newly created IDs through
the existing sync engine. Existing event mappings therefore remain idempotent,
and no historical backfill occurs. A persisted cursor is recommended before
increasing the rollout batch size.

## Deferred

Replacement and general Cancelled sync remain out of scope. Deletion is limited
to mapped, future, uncompleted Regular events removed by recurrence reconciliation.
No recurring Google event, webhook, two-way sync, or historical backfill is added.
