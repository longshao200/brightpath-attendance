# Google Calendar function audit

Scope: staging source as audited on 2026-10-03. BrightPath is authoritative; no
provider event is discovered by title, date, or other fuzzy metadata.

## Architecture and call graph

```text
Class/Lesson mutation
  -> durable BrightPath database write
  -> waitUntil lifecycle scheduler (or the five-minute materializer cron)
  -> syncLessonToGoogle(lesson ID, operation)
  -> active/eligible lesson and Class lookup
  -> Teacher connection lookup and token refresh
  -> lesson_calendar_links reservation/read
  -> reconcileGoogleEvent
       mapped live event: PATCH
       no mapping/event: POST
       404/410/cancelled tombstone: persist a new mapping generation, POST
       POST 409: PATCH the same generation
  -> require one successful mapping update
  -> SYNCED or FAILED with a safe error code
```

Cleanup is the reverse projection: cancel/archive/replacement selects an exact
BrightPath mapping, DELETEs that event ID, accepts provider 404/410 as success,
and only then removes the mapping. It never searches a Calendar.

## Call graph inventory

| Entry point | Scheduler / helper | Provider operation | Failure behavior |
| --- | --- | --- | --- |
| Add Class | materialize -> deferClassCalendarSync | POST/PATCH each Regular lesson | Class remains saved; mapping records failure |
| Edit Class / teacher or schedule change | materialize -> mapped cleanup -> syncRegularLessons | DELETE old projection, then POST/PATCH | a failed cleanup now blocks replacement sync for that lesson |
| Auto Sync OFF on Class edit | deferClassCalendarSync with no sync IDs | DELETE mapped future Regular lessons | Class preference remains saved |
| Extra lesson | waitUntil(syncLessonToGoogle) | POST/PATCH | lesson remains saved |
| Replacement | DELETE exact original mapping, then shared sync | DELETE, then POST/PATCH | replacement sync does not run when original cleanup failed |
| Cancel lesson | deleteOwnedFutureGoogleEvent | DELETE | cancellation remains saved and warning is returned |
| Archive Class | bounded mapped cleanup | DELETE | archive remains saved and partial failure is returned |
| Restore Class | rematerialize -> lifecycle waitUntil | POST/PATCH | restore remains saved; Auto Sync OFF skips |
| Restore lesson | lifecycle waitUntil | POST/PATCH | restore remains saved; eligibility is rechecked |
| Recovery Center restore | waitUntil(shared sync) | POST/PATCH | restored data remains saved |
| OAuth reconnect | future eligible lesson backfill | POST/PATCH | connection remains saved; mappings expose failures |
| Five-minute cron | materialize -> syncRegularLessons | POST/PATCH | next cron is a retry for Regular lessons |

## Lifecycle state table

| BrightPath state | Mapping state | Provider state | Reconciliation |
| --- | --- | --- | --- |
| eligible ACTIVE | absent | absent | reserve PENDING generation, POST |
| eligible ACTIVE | PENDING/FAILED, no event ID | unknown | POST deterministic generation; 409 -> PATCH |
| eligible ACTIVE | SYNCED with event ID | live | PATCH and retain one mapping |
| eligible ACTIVE | any mapping with event ID | 404/410 | rotate persisted generation, POST, store new ID |
| eligible ACTIVE | any mapping with event ID | `status=cancelled` | treat as tombstone, rotate, POST |
| CANCELLED / REPLACED / historical | any | any | never automatically recreate |
| Class Auto Sync OFF, Regular | any | any | no automatic create; edit removes future Regular projections |
| cancelled/archived cleanup | mapped | live | DELETE, then remove mapping |
| cancelled/archived cleanup | mapped | 404/410 | idempotent success, then remove mapping |
| provider failure | mapping retained | unknown | mark FAILED; BrightPath mutation is not rolled back |

Extra and Replacement lessons retain their explicit lesson-level sync choice.
Class Auto Sync gates Regular lesson materialization/sync.

## Restore failure root cause

Google retains a deleted event as a cancelled resource. The former implementation
used one provider ID derived only from the lesson ID. After cleanup removed the
mapping, Restore reserved another mapping but POSTed that same deleted provider
ID. Google could return 409, after which BrightPath PATCHed the tombstone. A
cancelled response could then be persisted as SYNCED even though no event was
visible. The old branch also recognized PATCH 404 but not PATCH 410.

There was a second restore gap: archived Classes are excluded from the rolling
materializer, while Restore previously selected only already-materialized rows.
A restored Class whose future window had aged out therefore scheduled zero
Calendar work. Restore now materializes its current eight-week window first.

## Consistency findings and residual risks

* Mapping ownership, cancellation, archive, and permanent-delete cleanup are
  ID-driven and do not touch unrelated events.
* Deferred work is registered with `waitUntil`; durable BrightPath writes happen
  first. There is no transactional coupling to Google.
* Mapping generations make create-success/mapping-write-failure retries
  idempotent: retry POSTs the same ID, receives 409, and PATCHes it.
* Teacher/schedule edit previously continued into sync even when old-event
  cleanup returned `FAILED`. It now suppresses the new projection for that
  lesson, preventing an old/new double projection.
* A different Google account connected for the same Teacher can make an old
  Calendar inaccessible. Without the old credential BrightPath cannot prove
  deletion succeeded. The mapping is retained as failure evidence rather than
  silently orphaning the old event. Main Admin/Teacher intervention is still
  required for this cross-account case.
* Deferred `waitUntil` work has no durable queue. A Worker termination after the
  BrightPath response but before completion can leave PENDING work. The cron
  retries Regular lessons and OAuth reconnect backfills all eligible types, but
  there is no general durable retry worker for Extra/Replacement lessons.
* Recovery and lifecycle handlers summarize asynchronous failures in logs; the
  initiating HTTP response can only truthfully report PENDING, not final provider
  success.

## Test-quality classification

* `google-calendar-restore-runtime.test.mjs` is a behavior-level provider state
  machine test using a fake HTTP provider. It covers 404, 410, cancelled 200,
  duplicate 409, retry, and mapping-generation identity behavior.
* `google-calendar-oauth.test.mjs` contains mocked HTTP behavior for safe Google
  errors; its call-graph checks are source assertions.
* `calendar-lifecycle-cleanup.test.mjs`,
  `calendar-lifecycle-restore.test.mjs`,
  `lifecycle-calendar-recovery.test.mjs`, and much of
  `google-calendar-sync.test.mjs` are source-contract tests. They prove that a
  branch/call/query exists, not that PostgreSQL, Workers `waitUntil`, and Google
  completed the real lifecycle.
* Materialization date/identity tests exercise pure behavior, while their API
  wiring checks are source assertions.
* No automated test in this repository uses a real staging Google account. Real
  provider validation remains mandatory and must not be inferred from green
  source or mocked tests.

## Staging validation plan

Use one dedicated future Regular lesson plus one Extra/Replacement fixture. For
each step, capture only lesson/class/teacher IDs, mapping status, safe HTTP status,
and provider event ID:

1. Sync and verify one visible event with correct Calendar/date/times.
2. Cancel or archive; verify DELETE and mapping removal, then verify absence.
3. Restore; verify the same BrightPath lesson ID, a new mapping generation,
   `SYNCED`, and exactly one confirmed provider event.
4. Repeat restore/retry; verify the same mapped event is PATCHed and no duplicate
   appears.
5. Delete the event in Google; retry and verify 404/410/cancelled-tombstone
   rotation creates one replacement.
6. Turn Class Auto Sync off; verify future Regular mappings/events are removed
   and Restore does not recreate them.
7. Disconnect/reconnect the same account; verify eligible failed work backfills.
8. Reassign a Class; verify old-Teacher DELETE completes before the new-Teacher
   event is created.

This audit did not deploy or mutate staging/production provider data.
