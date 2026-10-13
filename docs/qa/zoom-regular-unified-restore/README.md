# Unified single Regular Zoom lesson recovery

Base: `d2d8057037d569bc77ebac45b2746a9c0e5d67f1`, after successful `git fetch origin main`. Branch: `fix/unify-regular-zoom-lesson-restore`.

## Current evidence and scope

Read [Notion Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8) (edited 2026-10-13T13:53:22.957Z), Development Progress and AI Start Here. Current user instructions supersede older Notion entries allowing Zoom Replacement Restore. GitHub directly confirms merged PRs [#220](https://github.com/longshao200/brightpath-attendance/pull/220) (`320bc5b485aaa9751d2e3dbfe3461c142ecd7935`) and [#221](https://github.com/longshao200/brightpath-attendance/pull/221) (`18206774f6a76a0fa2d67a73df007b0804486914`); both are ancestors of the fetched base. Base also includes merged #223 Class fresh Restore cycles, which this change preserves.

Inspected current API, occurrence mapping/restore service, provider ledger, cancellation receipt, Class Detail and Zoom Schedule, and executed their current tests. #220 already introduced durable fresh one-off creation; #221 already introduced independently confirmed Replacement cancellation followed by exact source recovery. The remaining differences were allowed Replacement self-Restore, unequal schedule eligibility guards, and acceptance of a previous cancelled one-off ID on a subsequent independent Regular Restore.

Only single Zoom lesson Cancel/Restore changes. No schema, migration, dependency, Import, permissions, enrolment/history, Calendar rules or whole Class Archive/Restore redesign.

## Resulting rules

- Both imported and BrightPath-created Classes use the same `restoreZoomClassOccurrence` → `createFreshZoomRestoreMeeting` service for Regular recovery. Restore creates a new type-2 one-off and verifies its ID, account, host, time, duration, marker and join link. It does not GET or attempt to enable/reuse the old occurrence during Restore.
- Direct Regular Restore and confirmed Replacement cancellation recovery share exact lesson/slot/time, future start, schedule/platform, mapping, protected attendance and competing Replacement checks. Replacement recovery additionally requires the exact cancelled linked Replacement and its durable cancellation operation. Only verified/persisted identity precedes guarded local ACTIVE activation.
- Replacement cancellation remains independently committed. Failure in source creation, verification or local activation retains Cancelled Replacement and non-ACTIVE Regular; the two existing results and safe source-recovery retry remain visible. Replacement/Extra self-Restore is rejected by API, shared service and UI. Non-Zoom Restore retains its existing behavior.
- Persisted verified single-Regular receipts now include start time, duration and timezone; both API results return these alongside new ID/host/account/link. A single-Regular flag limits previous-one-off rejection and additional receipt fields to this workflow, preserving Class Restore callers.
- Keep existing audit CAS/operation markers before POST. Uncertain POST, receipt persistence failure, timeouts and lost replies reconcile the original marker rather than issue a second POST. Missing or ambiguous provider-list evidence stays pending. Explicit provider rejection may permit a safe retry. Both old recurring ID and immediately previous cancelled one-off ID are refused as fresh identities.

## Local verification

Only synthetic in-memory SQLite/PGlite, mocked Zoom and local component/Worker fixtures. No real Zoom, business database, Staging deployment or migration command was used. Existing tests may load SQL into temporary fixture databases; they do not apply application migrations to an environment.

`npm ci` installed locked dependencies with no package/lock changes. Missing SQLite CLI was unpacked from Debian into ignored `work/sqlite-cli`; full test commands prepend that directory to PATH. Sandbox network capability was necessary for local mock HTTP/Worker sockets and Node child-process IPC; this did not authorize or cause real provider calls.

Final Node 24.19.0 results:

- Relevant runtime/SQLite/PGlite/UI/provider/Calendar/Class regressions: **136/136 PASS**, 0 failed/cancelled/skipped (`node --test --test-isolation=none` over unified/new restore, Replacement auto-recovery, PG ledger, shared components, Calendar lifecycle cleanup, effective cancellation, preserved-series Class Restore, Google Calendar Restore, Replacement components, Zoom lesson actions).
- Legacy lifecycle/contract focused checks: **57/57 PASS**, 0 failed/cancelled/skipped.
- `PATH="$PWD/work/sqlite-cli/usr/bin:$PATH" npm test`: verified build **PASS** and complete **1342/1342 PASS**, 0 failed/cancelled/skipped.
- `npm run lint`: **0 errors / 2 existing warnings** (unused `editAttendance` and `selectedMeetings`).
- `git diff --check`, conflict-marker scan and scope inspection: **PASS**. No database/dependency/workflow/Import/Calendar-rule changes.

 Earlier attempts surfaced obsolete Replacement-Restore contract assertions, unavailable SQLite CLI and restricted local IPC; the corresponding contract expectations and test environment were corrected. Initial failures are not presented as successful runs.

## Pending Staging / real Zoom QA

Not run. In a separately authorized safe QA session, check both Class origins, old occurrence still readable, actual new ID/link/host/account/start/duration, two independent phase notices and source retry, real provider propagation and permission/rate-limit errors, request loss/Worker interruption, duplicate concurrent clicks and device behavior. Verify attendance/history/enrolment/slot identity and whole Class Archive/Restore independently. Local mock and CI results are not real Zoom or Staging evidence.
