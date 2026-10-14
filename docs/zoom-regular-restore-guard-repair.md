# Shared Zoom Regular Restore guard repair

Baseline: latest fetched `origin/main`, `c91dd624675e443cf633e01d2b96dfd82b5a3a85` (includes performance PR #228). Branch: `fix/zoom-regular-restore-guard`. No merge, deployment, migration or live provider operation.

## Reproduced cause

The reported “The exact restore target changed. Refresh before retrying.” is emitted by the first guard invocation in `createFreshZoomRestoreMeeting`. With a Weekly Slot storing `10:00`/`11:00` and the exact original Regular storing SQLite `time()` results `10:00:00`/`11:00:00`, the shared guard's strict JavaScript time equality returns false. All other identity, status, mapping and schedule predicates match. Explicit non-NULL dates reproduce this independently of date fallback. Both Created and Imported mappings and both account selections fail identically; no POST or restore receipt is created.

A separate independently reproduced mismatch is a NULL Weekly Slot start date. The rest of the V2 projection uses `COALESCE(ws.start_date,c.start_date)`, but the shared guard compares the lesson date with `String(null)` and returns false. Direct Restore also rejects the same valid record at its route schedule check. Cancelled-Replacement recovery's preliminary route check already handles the fallback, then fails in the shared guard (“The exact original Regular is no longer eligible for recovery.”).

Both final activation UPDATEs also use literal slot/occurrence time equality and `ws.start_date<=lesson_date`. Fixing only the provider guard would create a verified meeting but leave the original cancelled/replaced at publication. The repair therefore uses the same effective date and equivalent zero-second times at all three stages. `10:00:01` remains a genuine mismatch; times, teachers and slots stored on the original lesson are not rewritten. The shared non-Zoom Restore UPDATE retains its previous predicates.

Before changes, the 24-case positive SQLite matrix failed in every combination: Created/Imported × direct/Replacement recovery × accounts 1/2 × date-only/time-only/both. After repair it passes, including activation and repeated requests. Four additional PostgreSQL route cases execute using native DATE columns and the production SQL translator/row normalizer.

The host investigation reproduced an additional safety issue: the Regular helper selected another account user when the original saved host was unavailable. Regular Restore now requires that saved host and refuses a receipt whose recorded host differs. Class restoration retains its existing saved-host requirement; topic/schedule checks, CAS phases and generation transitions remain unchanged.

## Guard trace

| Predicate / phase | Evidence and retained protection |
| --- | --- |
| Required occurrence ID, actor ID and end time | Shared service requires an exact authorized operation. Routes retain Class and occurrence access checks and recheck Teacher access after verification. |
| Initial exact original | Active owning Class; REGULAR type; requested date, slot and minute time identity. No ambiguous lookup or sibling selection. Existing exact-slot/time negative tests retained. |
| Future start | Guard rejects starts before now. Existing past-date regression retained. Slot weekday and effective start date also remain required. |
| Cancelled Replacement | Exact ID, owning Class, REPLACEMENT type, CANCELLED status, `replaces_lesson_id` pointing to this original, no OPEN/CLOSED Attendance. Changed status, linkage and Attendance regressions reject before POST. |
| Original eligibility | Same Class, occurrence date, raw saved time values, teacher, slot, type and linkage as the snapshot. CANCELLED/ACTIVE accepted; REPLACED accepted only for linked recovery. OPEN/CLOSED Attendance or a non-cancelled competing Replacement blocks. |
| V2 Weekly Slot | Must belong to the same Class, exist, be ACTIVE and ZOOM. Effective date inherits only a NULL slot date. Weekday unchanged. HH:mm and the same HH:mm:00 are equivalent; nonzero seconds and changed start/end times still conflict. Legacy Class schedule fallback retained. |
| Provider mapping | Exactly one LINKED mapping; ACTIVE ZOOM slot mapping; same account and resource (or existing nullable resource fallback). Repeated guard must still match account, meeting and saved host. No arbitrary mapping selection. |
| Before POST | Guard runs initially and again after token/host reads, before CREATING CAS/POST. Mutations during TOKEN reject without creating a meeting. |
| After verification | Guard runs after GET and before VERIFIED receipt publication. Mutations during GET leave CREATED for reconciliation, never publish success or make a second POST. A later authorized snapshot may reconcile the same meeting when still eligible. |
| Saved host | Original host selected within original account; unavailable/missing host blocks. Changed receipt host blocks before further provider work. No host fallback for single Regular Restore. |
| Receipt identity | Existing account, old recurring resource, input time/duration/timezone/recurrence and recovery operation remain checked. Generation registration and updates retain durable compare-and-swap. |
| Retry generations | Lost POST retains CREATING; retry lists the operation marker and verifies the same new ID. Repeated confirmed requests use the same generation. After subsequent confirmed cancellation, next Restore gets a new generation and rejects the superseded ID. Replacement cancellation remains independently committed. |
| Local publication | Same snapshot, active Class/slot, effective date/time, no protected Attendance or competing Replacement; cancelled Replacement still links to exact original. Original activates only after provider verification. |

## Changes

- `lib/zoom-class-sync.ts`: inherit NULL slot dates and compare equivalent zero-second time formatting in the repeated shared guard.
- `app/api/app/route.ts`: apply that fallback in direct Zoom eligibility and equivalent date/time predicates in both Zoom activation UPDATEs. Keep non-Zoom UPDATE behavior unchanged.
- `lib/zoom-restore-provider.ts`: require the original saved host for single-Regular creation and receipt reconciliation. Existing guard, provider verification, CAS/idempotency and retry-generation flow remains intact.
- `tests/zoom-regular-restore-v2-guard.test.mjs`: 80 behavior tests with two active Zoom slots, different saved teachers/hosts, both accounts, Created/Imported mappings, direct/recovery, actual SQLite time formatting, NULL-date inheritance, repeated guard mutations, PostgreSQL, lost responses and generations.
- `tests/support/zoom-restore-runtime.mjs`: allow account-specific mock host lists and record Calendar sync calls; defaults preserved.

The positive matrix compares Class, Weekly Slot, provider mapping, sibling lessons, Attendance sessions/records and sibling provider resources before/after. It also checks the returned exact account, saved host, new one-off ID, start/duration/timezone, VERIFIED receipt, single POST, repeated-request idempotency and occurrence-specific Calendar refresh. Created cases run the real recurring creation/mapping service against mock Zoom; Imported cases use saved imported recurring mappings. No live Zoom/Google calls are made.

## Validation

- Focused restore, ledger, PostgreSQL and Google Calendar suite: 149/149 passed; zero failures/skips.
- New behavior regressions: 80/80 passed.
- Full suite: 1,483/1,483 passed, zero failures/skips. Production build (included in `npm test`) passed.
- Lint: zero errors; two existing unused-variable warnings in `app/page.tsx` and `components/zoom-import.tsx`, untouched.
- `git diff --check` and anchored conflict-marker scan of tracked/new files passed.

Run locally with Node 24 and dependencies installed:

```sh
node --test tests/zoom-regular-restore-v2-guard.test.mjs tests/zoom-regular-unified-restore.test.mjs tests/zoom-new-restore-runtime.test.mjs tests/zoom-preserved-series-restore-runtime.test.mjs tests/zoom-class-restore-postgres.test.mjs tests/zoom-restore-ledger-postgres.test.mjs tests/google-calendar-restore-runtime.test.mjs tests/calendar-lifecycle-restore.test.mjs
npm test
npm run lint
git diff --check
```

The full suite needs `sqlite3` on PATH in addition to Node's SQLite support. Validation used the existing local SQLite CLI under `work/sqlite-cli/usr/bin`.

Staging failures are user-provided evidence; the exact local conditions above reproduce the regression. Live staging verification after review is still required. No guard bypass, blind provider retry, optimistic success, UI change, schema change or unrelated refactoring.
