# Legacy Permanent Remove verification repair

Successfully fetched main/base: `34671b96ea9bf51bae204ae7966f7136a691c828`. Independent branch: `fix/legacy-permanent-remove-verification`. Read current Notion Requirements, Development Progress and QA records, and reviewed merged #207, #217, #218, #219 and #222 metadata/current implementation and tests.

## Real historical outcomes remain unknown

| Operation | Established association | Evidence available in this task | Outcome |
| --- | --- | --- | --- |
| `90836dd7-5ed2-46ed-b38e-5fde9fba9d6e` | 25-item operation | User reports historical HTTP503 / STUDENT_REMOVAL_SCHEMA_NOT_READY / UNCONFIRMED. Notion records earlier user-supplied SQL observations of no exact receipt/audit/Recovery/fence; those are historical observations, not queries performed here. | UNCONFIRMED |
| `7c00499d-491f-4323-bcb7-ea7e5db55d8f` | Exact relationship to the 63-item notice is unconfirmed | Same reported HTTP503/code/outcome. No original Network logs or exact receipt result supplied here. | UNCONFIRMED |

No evidence establishes that these operations belong to different accounts. Current environment readiness has no database/Cloudflare read identities or runtime secrets. Original requests, transaction outcomes, current authoritative receipts and deployed Hyperdrive origin cannot be inspected here. A 503 on a status read is not a failed deletion, and current Student presence/absence is not original transaction evidence. #217 classified all receipt-read exceptions as schema-not-ready; #218 already corrected that distinction. Do not declare rollback, missing schema or successful removal from that historical code alone.

GitHub deployment history **is** verified: [run38416256634](https://github.com/longshao200/brightpath-attendance/actions/runs/38416256634), job115361358636, checked out base34671b9, Deploy staging Worker succeeded, 2026-10-13 **22:53 MYT**, version `e3c17073-74bc-4334-9431-ffa29479a648`. It contains all five merged repairs, including #222. This does not establish current live binding/DB state or historical outcome. The separate [migration38381672021](https://github.com/longshao200/brightpath-attendance/actions/runs/38381672021) is recorded successful for1820677; prior Notion records actual0022 completion at18:12 MYT. This session did not run either operation. Do not assume this proves the original Worker/SQL Editor/migration database identities match.

## Confirmed source defects and repair

1. A legacy read-only missing/incomplete receipt can only return UNCONFIRMED; no submission/fence/resumption occurs. Client polling nevertheless repeated forever and discarded the blocked status reason. The list claimed automatic verification continued for every unresolved item. The server now explicitly identifies historical missing/incomplete receipt verification as blocked without changing its outcome. Client preserves schema/access/database reasons, pauses definitive blocking errors immediately, pauses legacy outages after one bounded round, and limits current-protocol transient checking to five rounds. Manual **Check result** queries the original operation. Blocked journals stay UNCONFIRMED; bounded retries never prove rollback.
2. The account-wide journal and legacy-key guards prohibited every new Student operation. Preserve older operation journals in an indexed, account-scoped diagnostic history before replacing the active pointer. Original operation IDs, selections, attempts, readable names and the legacy source journal remain available; original unrelated legacy/global keys are not cleared after a new operation completes. Both 63 and25 notices can coexist in one account. New unrelated actions work. An unknown deletion still reserves its exact Student identities across page reload and every scope, including single-Student deletion; selecting them for a fresh permanent operation fails before POST. Reconciling an existing operation always uses reads, even if a stale object labels it pending.
3. Paused history has separate truthful counts/reasons and manual checks. It does not disable the new-action toolbar. Scoped events/history and authenticated-context guards prevent account leakage or delayed response overwrite. Terminal results already saved cannot be downgraded by an older check object. Original completed receipts take precedence over a newer superseding receipt: actual success is displayed as SUCCESS, not SUPERSEDED.

#207 atomic deletion/receipt/Recovery/audit/dependency rules, permissions and90-day retention are unchanged. No schema, migration, deployment, provider or unrelated feature changes. This repair does not manufacture FAILED receipts, fence historical operations, retry/split old deletions or clear unknown journals to hide notices. The latest user instruction permits pausing blocked verification; it does not retire the unknown outcome as a terminal success/failure.

## Verification

All Students/data are synthetic, in isolated SQLite/PGlite, with actual API/service SQL and client/component handlers. No real Student operation or Staging request was replayed. Fixtures may create/load their own temporary schema; no environment migration was run.

Focused and full tests cover63/25 missing receipt, completed receipt, confirmed rollback, schema/access/database outage, same-account dual journals, account switch during delayed read, reload, bounded background stop, manual safe reconciliation, quota failure, original-operation protection and working new unrelated archive/permanent operations. Component tests verify paused counts/reasons, manual Check result using the original operation, duplicate-click guard, enabled new-action toolbar and filtering stale account state.

Final Node24.19.0 results:

- Focused: **94/94 PASS**, 0 failed/cancelled/skipped, over `legacy-permanent-remove-verification`, `student-bulk-list-components`, `student-bulk-removal-components`, `student-removal-supersession`, `permanent-removal-staging-reconcile`, `student-bulk-removal-runtime`, `student-bulk-operations-runtime`.
- `PATH="$PWD/work/sqlite-cli/usr/bin:$PATH" npm test`: verified build **PASS**, full **1359/1359 PASS**, 0 failed/cancelled/skipped.
- `npm run lint`: **0 errors / 2 existing warnings** (`editAttendance`, `selectedMeetings`).
- `git diff --check`, conflict-marker and scope checks: **PASS**.

 `npm test` includes the verified production build; local SQLite CLI lives in ignored `work/sqlite-cli` and is prepended to PATH. Network capability is used for local test HTTP/Worker sockets and Node child-process IPC, not real service writes. Initial failures from an obsolete all-operations-blocked assertion and a missing newly-linked helper in a component test fixture were corrected; they are not reported as passes.

## Remaining evidence / QA

Real63/25 outcomes and the second operation's exact notice association remain unresolved. An authorized read-only investigator needs original request/invocation identity/timestamp/outcome, exact account/selection match, deployed Worker version and DB-origin equality, original receipt state, and correlated snapshot/audit/fence evidence. If logs no longer exist, explicitly retain that limitation; do not replay the deletion to diagnose it. The status API with receiptVersion1 can fence and is not a generic read-only investigation tool.

Staging browser/reload/account-switch QA of this new repair is NOT RUN. No deploy, merge, migrate or real Student deletion performed by this session.
