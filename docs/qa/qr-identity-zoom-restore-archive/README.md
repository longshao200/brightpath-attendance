# QR identity and fresh Zoom restoration

Branch base: `23019585d746d0cbfb648df258a962079a2db20b` (fresh successful fetch before edits). During this task, external merge of PR #219 advanced main to `9fc2781b1623b12f28cabc13919d3a0eeacea9ff`; this branch does not duplicate that lock/workflow change.

## Evidence and scope

The current Notion requirement supersedes school/level disambiguation and provider-recover/verify-only Restore behavior. No readable video attachment was available. Diagnosis here comes from source and isolated runtime tests; no live Zoom, Worker logs or Staging performance evidence was available.

- QR POST previously identified by normalized name, then required school/level for homonyms. The picker already kept duplicate rows but submitted only the displayed name. It now submits a SHA-256 opaque value scoped to the bearer QR token, session and exact Student. The public roster contains only name and opaque selection, never internal Student identifiers or school/level. Legacy unique-name submission remains unambiguous; a name-only homonym, invalid/revoked selection or wrong session cannot record Attendance. OPEN, expiry, active Class/Student/enrolment and duplicate/Teacher-correction protections remain enforced at write time.
- Zoom occurrence Restore previously verified an old cancelled occurrence, blocked Replacement and could reactivate its source Regular. Restore now creates a new one-off on the correct account, guarded by existing occurrence/slot/source eligibility. It retains Lesson identity and historical Attendance, never changes the original Regular when cancelling/restoring a Zoom Replacement, and projects the new meeting/link into both existing page and Zoom Schedule APIs. A narrow Calendar sync guard prevents a restored Zoom Replacement from deleting its original Regular event.
- Existing audit storage persists a compare-and-swap operation before provider POST. Explicit provider rejection is retryable; lost/5xx responses retain a pending creation and reconcile the operation marker, never blindly POST again. Concurrent contenders share that operation. Returned ID/account/host/time/duration/link/marker and local lifecycle are verified before successful Restore. Pending or changed schedules suppress stale links. Existing Class permanent cleanup also includes these new occurrence-owned resources and blocks on an uncertain identity; Recovery and Student removal rules are unchanged. Provider pagination is bounded and an incomplete scan cannot confirm success.
- Imported Class Restore keeps a confirmed valid original. A confirmed missing meeting (Zoom code 3001), or a series with no usable future occurrences, permits a new recurring identity while the Class remains archived until verification. Auth/network failures and partially active incompatible series remain blocked. Historical mappings are retained as IGNORED; protected dates and restored one-offs are excluded from the new series. Multi-account partial progress is retained for safe retry.
- Archive previously cancelled future occurrences serially, and checked cleanup receipts repeatedly per mapping. It now reads receipts once per Class and uses at most two series workers, each with four cancellation workers. Final provider GET and exact absence checks remain mandatory; failure keeps the Class active. It never deletes a recurring series to optimize Archive.

No dependency/workflow/schema/migration, Reports, bulk Student removal or other business changes are part of this branch. No real Student/provider action, migration, merge or deploy was performed.

## Validation stages

- **Source/local:** Node 24.19.0 / npm 11.9.0, isolated SQLite and PGlite, mocked Zoom/Google providers. Final `npm test`: verified build PASS and 1281/1281 full tests, zero failed/cancelled/skipped. Focused cleanup regression: 147/147. See validation.json. Build PASS; lint 0 errors / 2 existing warnings. Diff whitespace and conflict scan are checked before commit.
- **Actual local UI:** the real React QR page and API, loopback-only browser, synthetic 3/63-name rosters, two homonyms, search/empty result, explicit second-identity selection, no school/level input, disabled/no-selection submission, loading/duplicate protection, keyboard/focus and simulated soft-keyboard viewport. Browser errors: none. These are implementation screenshots, not design previews or real-device QA.
- **CI:** pending until the new Draft PR checks run; CI status is recorded separately in the PR/Notion.
- **Staging deployment:** NOT RUN for this change.
- **Real Staging/provider QA:** NOT RUN. Provider permissions, agenda/list visibility, propagation, production concurrency/rate limits and real device keyboard remain unverified. If provider POST outcome cannot be established, Restore remains incomplete with a safe error instead of creating another meeting.

## Archive timing (mock only)

Three trials per sample, median elapsed time. Both baseline and changed **exact source helpers** use synthetic provider state and 10ms latency per mocked GET/DELETE. This measures future-occurrence cleanup, not full Worker/Class Archive latency. Baseline SHA is the branch base above. Request count includes initial/final GET, not OAuth/booking/Calendar stages.

| Future occurrences | Before ms | After ms | Requests before/after | Peak before/after |
|---:|---:|---:|---:|---:|
| 1 | 31.20 | 31.12 | 3 / 3 | 1 / 1 |
| 5 | 71.34 | 40.99 | 7 / 7 | 1 / 4 |
| 25 | 274.41 | 91.76 | 27 / 27 | 1 / 4 |
| 63 | 660.80 | 182.84 | 65 / 65 | 1 / 4 |

[Raw trials](archive-timing.json). The measured bottleneck was serialized provider round trips; necessary provider mutation count is unchanged. Whole-Class receipt-query reduction is source analysis, not a measured live database speedup.

## UI evidence

![Two distinct same-name options](qr-3-panel.png)
![Panel bounded by simulated keyboard viewport](qr-keyboard-viewport.png)
![Second homonym successfully recorded in the isolated database](qr-homonym-exact-selection-success.png)
