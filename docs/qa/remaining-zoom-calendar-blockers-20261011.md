# Remaining Teacher blockers — 11 Oct 2026

## Baseline and evidence

Successfully fetched `origin/main`: **b66231288f0d44ffee6e9e89066531aca0ee952c**, merge of PR #202. Verified #202 head is an ancestor before creating `repair/remaining-zoom-calendar-blockers-20261011`. Read its QA handoff, latest Notion Current Requirements, Teacher Checklist and Development Progress. The current user request starts the Calendar investigation despite the older Notion postponement. #202's Finalize/shared-team/schema safety remain intact.

Staging build/SHA remains unavailable. Main is not substituted for a deployed SHA. No new staging UI mutation, Zoom/Google request or database connection was made.

Evidence categories:

- **Direct read-only Cloudflare metadata (this run):** connected app returned Worker settings HTTP 200 and Hyperdrive HTTP 200. Worker uses PostgreSQL; deployed Hyperdrive binding matches the repository configuration; origin metadata is present. No IDs/origin/connection values or secrets are in the diagnostic output. This is metadata evidence, not physical database/schema evidence.
- **Database BLOCKED:** local `STAGING_DATABASE_URL`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are absent. The app's metadata access does not provide a database reader. No physical column/journal check or migration was attempted. Local CLI returns `DATABASE_READ_CREDENTIALS_UNAVAILABLE`.
- **User-assisted Calendar evidence:** Teacher A, CHONG JUN WEI, reports no event for `QA-E2E-20261011-01 S-M2`, 15 Oct 2026 07:00–07:30 Asia/Kuala_Lumpur. Marked **用户协助验证**, separate from independent provider evidence. Teacher B, NG CHUN KIAT, is not connected; no event is expected for B. No independent Calendar event lookup or task/mapping logs have been obtained.
- Earlier Notion screenshot's Hyperdrive HTTP 403 used GitHub workflow credentials. Current connected-app 200 does not prove GitHub environment token permissions were fixed.
- Notion read only. Previous rejected writes were not retried; this file is the handoff.

## 1. Extra/Replacement creation — database dependency remains BLOCKED

#202 already rejects missing booking/lesson Calendar columns before local booking writes and Zoom side effects. This repair does not disable the guard or claim that rejection restores creation.

New manual tool: `npm run diagnose:staging-booking-schema`.

Before database connection it requires Worker/binding/origin identity verification and the deployed `BRIGHTPATH_DATABASE=postgres` selector. Merely finding a matching Hyperdrive binding is insufficient: runtime otherwise can use D1. After identity is confirmed it enters `BEGIN TRANSACTION READ ONLY`, reads physical column definitions, recipient indexes, transition table and executable migration hash counts, and always rolls back. It emits whitelisted facts/conditions only; no connection values, hashes or raw provider/database errors. It neither imports nor invokes the migration runner's mutation path. No deploy workflow changed.

Important migration finding:

- PostgreSQL `0006_teacher_scheduling_preferences` contains legacy Class/lesson preference columns, but `_legacy-untracked.json` explicitly marks it a **non-executable pre-baseline artifact**. The current runner excludes it from its executable journal. It must not be labelled pending simply because its hash is absent, or replayed blindly.
- `0019_calendar_recipients` is executable and adds booking `calendar_sync_enabled` (integer NOT NULL DEFAULT 0), recipient index and transition table.
- SQLite booking migration remains `0015_calendar_recipients`. Both schema declarations, journals and runner are unchanged. This tool is PostgreSQL/staging-specific; it does not pretend to diagnose D1 through a PostgreSQL reader.

Administrator handoff (no authorization to migrate is implied):

1. Obtain an approved read-only staging DB connection matching the deployed origin and authorized Cloudflare read credentials. Run only the new manual diagnostic, **not** a deploy or migration workflow. Inspect the staging Environment secret overrides for `STAGING_DATABASE_URL`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`; Worker-read and Hyperdrive-read permissions must belong to that account. Do not paste values into chat.
2. Capture only safe identity booleans/statuses and the result condition/column booleans/counts:
   - `MIGRATION_PENDING`: executable 0019 absent and its physical additions absent; review existing migration and obtain **separate migration authorization**.
   - `SCHEMA_JOURNAL_INCONSISTENT`: recorded hash and physical additions disagree, duplicate record or invalid definition; investigate/reconcile, do not replay blindly.
   - `LEGACY_BASELINE_INCOMPLETE`: legacy Class/lesson preference columns missing/incorrect; review a separately approved repair plan. Do not run the untracked 0006 as if it were pending.
   - `JOURNAL_UNAVAILABLE`: executable history cannot be confirmed; establish the correct baseline first.
   - identity/engine rejection: fix/read the correct environment/binding configuration before any DB work.
3. Only after physical readiness is independently confirmed, perform one authorized QA Extra and separate Replacement request. Verify exactly one booking/lesson/provider meeting and target Teacher. This remains post-deployment/authorized staging work, not PASS here.

## 2. Deleted Zoom Regular occurrence — provider contract remains BLOCKED

Current Cancel uses exact account-qualified `DELETE /meetings/{meetingId}?occurrence_id=...`, captures the original occurrence identity before deletion and confirms target absence. It preserves the original recurring series, siblings, mapping and audit receipt. #202 Restore uses provider GET and verifies that same account/meeting/occurrence/date/start/duration before local activation; it cannot restore a deleted target by itself.

Existing source-grounded investigation in `docs/zoom-preserved-series-restore-repair.md` (official contract checked 9 Oct) records:

- `PUT /meetings/{meetingId}/status` supports **meeting-level recover**, not a documented deleted-occurrence selector on a preserved live series.
- Series PATCH/recurrence rewrite does not provide a history/sibling-preserving single deleted-occurrence recovery guarantee.
- No documented same-series POST for adding one deleted occurrence was established.

This run attempted to fetch the official current Meetings OpenAPI at https://developers.zoom.us/api-hub/meetings/methods/endpoints.json; retrieval returned HTTP 403. Official current capability refresh is therefore **BLOCKED**. The older contract evidence and dated staff statement are not presented as proof of every current account capability. No undocumented query/body, series PATCH/recreation or one-off replacement meeting was implemented.

Safe options:

1. Owner/Zoom Support confirms recovery of the **original occurrence** on the original account/series; then existing Restore independently re-verifies it. External recovery requires separate authority; no experiment performed here.
2. Obtain a current official endpoint/operation contract for single-occurrence recovery/addition on the preserved series, including recurrence/history semantics, retry idempotency and the returned identity. Only then implement it with fake-provider acceptance. If the ID changes, append old-to-new occurrence audit/receipt relation; keep the original historical identity and do not rewrite siblings/mapping. No provider contract was invented in a fake.
3. An explicitly approved manual new booking is a distinct replacement identity, **not** successful recovery of the original Regular. This repair does not choose that fallback.

Existing fail-closed tests cover both accounts, FIXED/TEAM, siblings, repeat/concurrent Restore, missing/deleted/changed identities and provider failures. Zoom Extra/Replacement remain prohibited from Restore. No Zoom Cancel/Restore/Import production code changed.

**True deleted-occurrence Restore is not completed by this PR.**

## 3. Calendar — confirmed local code defects repaired

These defects were reproduced with actual service/component behavior and fake HTTP; they are **not attributed as the staging missing-event root cause** without task/provider evidence.

1. Calendar create/update/token refresh requests had no operation timeout; response-body parsing could also wait indefinitely. Calendar sync now opts into an 8-second request/body deadline and abort, and Calendar deletion has an 8-second abort deadline. Timeout produces safe `GOOGLE_REQUEST_TIMEOUT` failure and preserves mapping generation/event evidence. Retry handles uncertain committed creation through the existing deterministic ID + 409 reconciliation, producing one event. Default OAuth helper calls remain unbounded as before; OAuth scopes, credentials, callback/connection flows and saved settings were not changed.
2. Old incomplete attempts had no expiry projection: enabled/connected + no successful mapping could remain PENDING indefinitely with a syncing label. A persisted, eligible future ACTIVE lesson that remains incomplete for **five minutes** is projected retryable with `SYNC_NOT_COMPLETED`. This is a local non-completion/deadline signal, **not proof of provider rejection**. Recent requests, missing age evidence, virtual unmaterialized lessons, OFF/unconnected targets and completed history are not reclassified. Class/lesson update timestamps reset the pending window; mapping timestamps are included in actual projections. Pending now says **Calendar pending**; explicit user-triggered processing says Calendar syncing.
3. A successful HTTP response lacking an event ID was accepted by falling back to the attempted ID. Wrong IDs were also stored. Now only the returned expected event identity can be marked SYNCED. Missing/wrong ID leaves FAILED, retains the mapping and retries through the same generation without duplicates.

Recipient and lifecycle logic is preserved: FIXED/Extra/Replacement target scheduled Teacher, TEAM targets active saved team members with their own switches/connection. A may retry B but cannot redirect B's lesson to A. In the actual A-connected/B-unconnected fake scenario, only A receives an event; B is explicitly NOT_CONNECTED. Existing per-recipient partial failure/retry, Replacement source cleanup/recovery and Archive/Restore tests pass. No manual event, provider identity or CLOSED history is changed by this repair.

Per-request deadlines do not introduce a durable task queue or prove every large background batch finishes before Worker termination. Interrupted/not-started persisted lessons become visibly retryable; task/mapping logs and external acceptance still require staging. A SYNCED mapping remains an API result, not independent confirmation that the user sees an event in Calendar.

## Validation

- Focused behavior/integration suite: **175/175 PASS**.
- Full `npm test` (including verified build): **1022/1022 PASS**.
- `npm run lint`: PASS, 0 errors / 6 pre-existing warnings.
- Separate `npm run build`: PASS.
- `git diff --check` and conflict-marker scan: PASS.
- Diagnostic tests execute only SELECT/read-only transaction/ROLLBACK against a simulated PostgreSQL client using the real executable migration plan; cover pending, drift, legacy baseline, duplicate journal, wrong physical definition, identity rejection, runtime engine selection, rollback and no secret leakage.
- Calendar tests execute actual SQLite-backed sync/API and real component handlers. Cover hung fetch/body, FAILED persistence/retry, uncertain committed event, malformed/wrong event ID, old/recent/unknown pending, virtual/history/OFF/unconnected exclusions, A/B TEAM targeting and no duplicates. Existing #202 Finalize/Zoom identity/schema-side-effect tests pass unchanged.
- No migration added/executed. No merge/deploy, real Zoom/Calendar call or production operation. Only Cloudflare read-only metadata calls were executed.

## Minimum staging retest and outstanding evidence

| Item | Code/local status | External acceptance |
| --- | --- | --- |
| Extra/Replacement creation | #202 safety preserved; new diagnostic PASS | **BLOCKED** on DB column/journal facts and separately authorized migration if needed |
| Deleted Zoom Regular Restore | Existing fail-closed verification PASS, no new recovery operation | **BLOCKED** on supported current provider contract/recovery; not completed |
| A S-M2 missing Calendar event | Request deadline, stale feedback and event-ID validation repaired locally | **用户协助验证: no event** before deployment; repair acceptance **BLOCKED** |
| B not connected | Fake TEAM sync sends no B event; local PASS | No event expected; no B connection changes requested |
| Calendar lifecycle/partial retries | Existing and focused fake tests PASS | Independent event/task/mapping verification **BLOCKED** |
| Finalize/shared team/history/#202 | Regression suite PASS, preserved | No new staging round; retain prior QA evidence |

After merge and an authorized deployment (neither performed here): record actual build/SHA, run the read-only schema diagnostic, then only the existing QA fixtures' focused creation cases. For Calendar, verify A's S-M2 15 Oct 07:00–07:30 expected single event using the saved scheduled teacher/calendar; request safe task/mapping error/status/timestamp and independently compare event count. Do not expect B to receive it. Retry once after status is known; verify the same mapping and no duplicate. Use a separate safe QA Replacement/remove/Archive/Restore lifecycle only if provider resources are authorized. No need to repeat the nine-Class matrix. No QA resources were created/changed/deleted this run.
