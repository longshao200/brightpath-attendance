# Remaining Zoom Regular Restore failures — native PostgreSQL repair

Baseline: freshly fetched `origin/main`, **d048fbe30f7701d267a9d49554da92fc6b8765e4**, including merged PR #229. Independent branch: `fix/zoom-restore-native-time`. Current Notion [requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8), [progress](https://app.notion.com/p/3ea8e92e6ba781d7a676cde56e26d57c) and [QA evidence](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25) were fetched. The latest Replacement-cancel rule and this user's current request supersede older contradictory entries: recover the exact eligible Regular, using a fresh verified one-off, while keeping Replacement CANCELLED.

## Independently reproduced causes and phases

### BUG A: native TIME activation SQL

The PostgreSQL migrations define native TIME on Classes, Weekly Slots, lesson instances and Zoom bookings. PR #229's tests converted dates to DATE but left time columns TEXT, missing the operator error. The strengthened fixture converts **all start_time/end_time columns to TIME** and executes actual route/guard/publication SQL through the production translator and row normalizer.

Both Created and Imported direct Cancel/Restore fail with PostgreSQL **42883**, `operator does not exist: text = time without time zone`. Captured failing SQL is the actual `restore_lesson` activation UPDATE, specifically:

```sql
(ws.start_time=lesson_instances.start_time
 OR ws.start_time||':00'=lesson_instances.start_time
 OR ws.start_time=lesson_instances.start_time||':00')
```

Concatenation yields TEXT; the other operand is native TIME. PostgreSQL resolves every OR operator during parsing, so the valid TIME=TIME branch cannot short-circuit this type error. The same error exists for end time. Parameter-bound occurrence TIME values and earlier eligibility/shared guard queries execute successfully. **Provider creation/verification has already succeeded and the durable receipt is VERIFIED; local activation fails and the original remains CANCELLED.** No receipt is erased or extra meeting submitted on retry.

Repair casts both sides of the two Zoom publication time comparisons to TEXT before applying the existing equivalent-zero-second comparisons. Native PostgreSQL TIME uses its canonical seconds format; SQLite still accepts HH:mm and the same HH:mm:00. Genuine time changes, including nonzero seconds, remain blocked by the shared guard. Non-Zoom publication predicates and the global PostgreSQL adapter are unchanged.

### BUG B: same native TIME failure, plus direct retry context

Created/Imported Replacement cancellation reproduces the same failure in its original-Regular activation UPDATE: cancellation receipt CONFIRMED, Replacement CANCELLED, original REPLACED, provider receipt VERIFIED, then SQL 42883. The existing phase-level catch returns exactly the user-reported generic original-recovery warning. This is not a cancellation/provider failure.

Separately reproduced on **SQLite and native PostgreSQL**: after a successful verification but zero-row activation, the Class Detail “Restore Lesson” action sends `restore_lesson` for the REPLACED original. The route accepts REPLACED, but calls the shared guard without the recorded Replacement recovery context. The guard correctly rejects REPLACED without that context and returns **“The exact restore target changed. Refresh before retrying.”**

Repair resumes only the original's existing provider receipt when its recovery operation matches **one exact confirmed cancellation receipt**, same Class/source/Replacement, and a CANCELLED linked Replacement. It rejects absent/ambiguous/unconfirmed/wrong-source receipts, CANCELLED provider generations and already-completed recovery generations; it never chooses the latest Replacement by date or guesses an operation. Original and Replacement Teacher access is checked before and after verification. The shared guard stays intact. Final activation rechecks linked Replacement status and protected Attendance; success records the existing source-restored audit and returns the existing confirmed projection. Provider retry uses the same operation/meeting.

An additional native DATE edge was independently reproduced: `schedule_start_date` is an aliased DATE not recognized by the adapter's date-only-name set. It becomes an ISO timestamp string; an original dated exactly on the effective start date compares earlier than that timestamp and is blocked. Casting this **one alias** to TEXT returns the civil date and keeps the inclusive start-date rule. No global row-normalization or Calendar behavior changes.

### BUG C: PENDING is a display/booking state, not proof of provider cancellation

The server paths were tested separately:

- **Actual unapproved PENDING request:** status PENDING, provider DISABLED, no provider ID, no approved Replacement occurrence. The original stays ACTIVE. `/api/zoom-schedule` cancellation changes only the request to CANCELLED and makes **zero provider calls**. A fresh Regular meeting would be unnecessary and incorrect. Source reservation audit uses the original occurrence ID, not the Replacement date.
- **PENDING booking with an exact approved Replacement/meeting:** `/api/app` confirms the exact account-qualified meeting cancellation and can recover the precisely linked original. Independently reproduced: the old booking flag UPDATE selected only BOOKED, leaving this linked booking PENDING even after the Replacement was CANCELLED. Repair includes PENDING **only for this confirmed Zoom Replacement lesson path**; retry repairs flags only after the confirmed cancellation receipt and CANCELLED provider flag. True unapproved-request behavior, Extra and non-Zoom behavior remain unchanged.
- **Approved and confirmed-cancelled bookings:** execute the same source recovery safely; cancelled provider resources are not deleted again. Replacement and Regular dates differ in the fixture (19 October vs 18 October); restored Zoom start is 18 October, selected by `replaces_lesson_id`.

**Unconfirmed staging attribution:** the screenshot-visible PENDING labels alone do not establish approved_lesson_id, provider ID, cancellation receipt phase or exact linkage. The MP4 exceeds the download tool's 32 MiB transfer limit; it was not decoded. Supplied screenshots and reported errors were inspected, but no live staging record/provider was accessed. PENDING itself is not claimed to cause SQL 42883 or the missing-context guard rejection. Live QA must record the actual booking/source/receipt state and original date.

## Coverage and evidence

- Native PostgreSQL schema uses actual DATE/TIME types; real SQL translator/normalizer, no successful SQL mocks for happy paths. Every executed SQL error is captured, and positive tests assert none plus one affected activation row.
- 68 new behavior tests: SQLite/native PostgreSQL × Created/Imported × accounts 1/2 × direct/approved/linked-PENDING/confirmed-cancelled; first-day date inheritance; rejected/failed/lost provider requests; mutated guards; activation throw/zero rows; durable retry/refresh; direct Class Detail recovery and refusal of invalid or completed generations.
- Previous V2 80-case guard/identity suite retained; its four PostgreSQL cases now use native TIME too. Common V2 fixture was extracted for reuse and SQL failure/row-count observation.
- Stable Class, Weekly Slot, saved teacher/account/host, exact original start/link, CANCELLED Replacement, sibling occurrences and historical Attendance are asserted. Repeated successful requests create no additional meeting. A rejected POST can be submitted again only after an explicit rejection proves no meeting was created; lost POST reconciles the original marker.
- Pre-fix 60-case native/SQLite investigation: **27 passed / 33 failed**. SQL/date-only correction: **52 passed / 8 failed**, isolating the linked-PENDING booking flag issue on both backends. Separate direct-context reproduction: **0/2 passed**, with the exact reported guard error. These are isolated synthetic tests, not staging measurements.
- Existing UI uses confirmed reactivatedOccurrence to update affected state, signals scoped refreshes, and retains loading until work settles. No page/component/label/navigation code was changed.

## Files and verification

Production change is limited to `app/api/app/route.ts`: portable Zoom time publication, civil-date alias, exact unfinished-generation retry and confirmed linked-PENDING booking flags. `lib/zoom-class-sync.ts`, `lib/zoom-restore-provider.ts`, `lib/postgres-d1-adapter.ts` and Google Calendar implementation were traced and remain unchanged.

Test changes: `tests/zoom-restore-native-time.test.mjs`, reusable `tests/support/zoom-restore-v2-runtime.mjs`, and the strengthened `tests/zoom-regular-restore-v2-guard.test.mjs`. `tests/zoom-phase4-provider-booking.test.mjs` now distinguishes initial cancellation from already-confirmed retry ordering; both must confirm provider work before cancelling booking flags.

Final validation: **1,551/1,551 complete npm test**, zero failures/skips; production build passed as part of npm test. **211/211 focused tests**, plus **5/5 ordering/provider tests**, passed. Lint: zero errors, two pre-existing unused-variable warnings in untouched `app/page.tsx` and `components/zoom-import.tsx`. git diff --check and tracked/new-file conflict-marker scan passed. The first full run passed 1,550 tests and failed one source-order assertion that did not distinguish confirmed retry from initial cancellation; the related assertion was corrected without weakening either phase, then the complete npm test/build rerun passed.

```sh
node --test tests/zoom-restore-native-time.test.mjs tests/zoom-regular-restore-v2-guard.test.mjs tests/zoom-replacement-auto-recovery.test.mjs tests/zoom-regular-unified-restore.test.mjs tests/zoom-restore-ledger-postgres.test.mjs tests/zoom-new-restore-runtime.test.mjs tests/google-calendar-restore-runtime.test.mjs tests/calendar-lifecycle-restore.test.mjs
npm test
npm run lint
git diff --check
```

Full suite requires sqlite3 on PATH; this environment uses the existing CLI under `work/sqlite-cli/usr/bin`. Node 24, SQLite/PGlite and synthetic mock Zoom/Calendar only. No remote database changes, migration, merge, deployment or real Zoom/Google resource operation.

## Remaining QA after review

CI, live staging/provider verification and video/server correlation are separate from local implementation. Verify both Created/Imported accounts and multiple saved hosts/teachers/slots, first-day NULL-date fallback, real account-qualified meeting IDs and original vs Replacement dates, PENDING unapproved vs approved-linked records, failed cancellation/creation/verification, activation retry, refresh/concurrent clicks, affected-page updates without reload and untouched historical Attendance/Calendar behavior. Retain operation IDs on uncertain results; never retry by issuing an untracked POST. No staging success claim is made here.
