# Zoom Class Archive/Restore: fresh identities for every cycle

Base: `2053f3f453089c8b709655fe4d16d48185707c4c`.

## Confirmed rule and inspected baseline

This requirement supersedes PR #220's reuse-if-valid Class Restore rule. Imported
and BrightPath-created Zoom Classes now use the same fresh-only policy. The
existing BrightPath Class, enrolments, lesson identities, Attendance and notes are
retained. No second Class is created.

The inspected current Archive code cancels future occurrences on precisely owned
account-qualified series, confirms cleanup and retains their mappings/history.
Its existing booking/restored-one-off cleanup deletes those separately owned
resources. Permanent Class deletion's provider behavior is unchanged. Import
accepts supported weekly recurrence and saves the source account/meeting/host,
slot relationships and provider mappings; created Classes use the same mapping
model. Archive's provider calls, concurrency and absence checks are retained.

## Implementation

Archive atomically records a durable Class cycle generation with ARCHIVED status.
Generation and cleaned-resource guards reject a late old Archive after a new
Restore, preventing it from archiving the newly restored local state. Repeated
Archive on an already archived Class does not start another cycle. Legacy archived
Classes initialize a durable cycle on their first new-policy Restore.

Restore never GETs the old series to decide whether to reuse it. For every active
Zoom Weekly Slot it prepares a new recurring series from saved Class/slot name,
subject, Malaysia time, duration and weekly recurrence. Nullable slot start dates
inherit the saved Class start date. Shared imported parent series are resolved
only through explicit same-Class account/meeting slot relationships; each current
slot receives its own new series. Saved host selection is strict: an unavailable
host fails without silently moving the meeting to another host/account.

Per-cycle/per-slot provider receipts use the existing audit schema and CAS
mechanism: READY → CREATING before POST → CREATED → VERIFIED. The operation marker
reconciles a lost POST via bounded provider listing/GET. Unknown creation never
permits another POST. Targets are frozen in receipts so a changed name/schedule
cannot activate stale provider work. Unpublished pre-cycle receipts are adopted
with the same operation marker; the old receipt stays untouched. Successful
adoption is recognized in subsequent cycles through durable local commit records.

New identity, host, topic, duration, link, recurrence and expected future times
must verify; cancelled/replaced/completed dates and restored one-off dates stay
excluded. Existing restored one-offs are rebuilt through their own recorded
bindings using current saved names/times and strict saved hosts. Independent
lesson Restore and Replacement Cancel recovery retain their existing semantics.

Provider preparation does not publish slot mappings. After every slot and existing
one-off override succeeds and Class access is rechecked, one local transaction
locks the Class/slots/mappings, checks the frozen frame using the existing NOT NULL
audit invariant, retires old mappings, inserts every new mapping, updates provider
pointers, and activates the same Class with the completed cycle. Plain unique
inserts reject conflicting or duplicated provider identities instead of merging
slots. Any statement failure rolls back all local publication.

A lost COMMIT response reconciles the whole saved Class/cycle/mapping frame.
Definite database rollback is reported as ZOOM_RESTORE_SAVE_FAILED with explicit
Class-not-committed feedback, allowing the actual lifecycle client to retry the
same durable provider work. Unknown save outcomes stay unconfirmed. Provider
failures expose bounded stage/code/account diagnostics, never credentials or
Student UUIDs. No old-ID fallback exists.

## Actual local commands

Node 24.19.0, npm 11.9.0. Only isolated synthetic SQLite/PGlite and mock Zoom.

```sh
PATH="$PWD/work/bin:$PATH" node --test tests/zoom-preserved-series-restore-runtime.test.mjs tests/zoom-class-restore-postgres.test.mjs tests/zoom-new-restore-runtime.test.mjs tests/zoom-replacement-auto-recovery.test.mjs tests/zoom-restore-ledger-postgres.test.mjs
PATH="$PWD/work/bin:$PATH" npm test
npm run lint
npx tsc --noEmit --incremental false
npx tsc --noEmit --incremental false --project /tmp/brightpath-zoom-class-typecheck-base/tsconfig.json
git diff --check
```

The baseline typecheck used a fresh git archive of origin/main with the same
installed dependency tree. Type diagnostics are compared by path/code/message,
ignoring temporary root paths and shifted line numbers. Typecheck is not claimed
PASS when inherited repository diagnostics remain. Final results are recorded
below and in PR/Notion; CI, deployment and real QA are separate stages.

Coverage: accessible old imported series, real mocked created-Class reconciliation,
separate and shared multi-slot mappings, current name/host/time, auth/503/create
failure, partial provider progress, local rollback/retry, actual lifecycle-client
retry, lost POST/COMMIT, concurrent Restore, two/three cycle recovery, uncertain
legacy adoption, changed targets/mappings, repeated provider ID rejection,
unauthorized Teacher, unchanged roster/Attendance/notes and unrelated meetings.
PostgreSQL tests run the production SQL translator and validate atomic publication,
late failure rollback and guard rejection with actual date/text/NOT NULL constraints.

## Remaining verification

No real Zoom account or real Staging data was modified. No migration, merge or
Staging deployment was executed. Real Zoom/Staging QA remains NOT RUN, including
provider pagination/marker availability, account host configuration, multi-slot
UI/link projection, worker interruption and repeated cycles against live Zoom.
Local mock/PGlite results do not establish any real Staging operation's outcome.

## Final local results

- Focused command above: 62/62 PASS, zero failed/cancelled/skipped.
- `npm test`: verified build PASS; complete suite 1329/1329 PASS,
  zero failed/cancelled/skipped.
- `npm run lint`: exit 0, zero errors, two existing warnings.
- `npx tsc --noEmit --incremental false`: exit 2; 35 diagnostics remain.
  Same compiler/dependencies on untouched base: exit 2, 36 diagnostics.
  Normalized comparison shows zero new diagnostics. This is **not** typecheck PASS;
  unrelated inherited typing errors were not suppressed or changed.
- `git diff --check` and changed-file conflict-marker scan: PASS.
- Scope review: four production files, four test/support files, two QA docs.
  Schema, dependency lock, workflow, Reports, QR and Student operations unchanged.

The eight-slot test enforces D1's 100-parameter limit for every statement. Guard
statements remain bounded while the whole publication is one transaction.
New PR CI is pending at commit. Staging deployment and real Zoom/Staging QA are
NOT RUN; no live-provider verification is claimed.
