# Test infrastructure and integration readiness — 2026-10-26

Status: **NO-GO for provisioning or deployment**. This is a source preparation and read-only audit, not real provider QA. No credentials were read, copied, rotated or committed. No provider requests, backup-object operations, live DDL/DML/grants, deployments, unlocks or merges were performed.

## Baseline and authority

- Fresh `git fetch origin main`: `3910c95b692fba563ce6d167df2d2f3b2f2aeb73` (merged PR299).
- Feature branch: `codex/test-integration-readiness`. Initial checkout was an older diagnostic branch, HEAD `7538de9a9d1c85e6747baa355854e4c869fb65aa`; pre-existing untracked `.playwright-mcp/` and `.vscode/` preserved.
- Read the live Notion Current Requirements, Decision Log, QA register and Coverage Map. The October 26 requirement explicitly allows real Test API testing as product intent. This task authorizes source preparation; provisioning and provider writes still require separate authorization.
- Relevant open PRs returned by GitHub: #197 schema-gate diagnostics; #179 attendance/substitute; #176/#160/#159/#158/#150 V2/Zoom/attendance; #167 import removal; #162 cancellation parsing; #155 Zoom lifecycle; #59 Calendar sync; #58 reports; #6 staging email/DB. They are outstanding proposals, not requirements or merged source. In particular #167 must not silently redefine current Zoom Import behavior.
- Preserve current rules: stable weekly slots; future edits cannot alter historical Attendance/Notes; exact Regular/Replacement/Extra/Substitute identities; imported account+meeting reuse; Regular soft cancel; distinct Class Archive/Restore fresh-provider rules; server-side Main Admin/Teacher/exact Substitute authorization; Calendar recipient/ownership behavior outside Test.

## Independently verified live metadata

Read-only Cloudflare connector GETs and Supabase catalog SELECTs on 2026-10-26 (MYT). No object content, passwords, OAuth tokens or secret values requested.

Evidence report timestamp: 2026-10-26 15:32:09 MYT. Inspector: connected Cloudflare account and Supabase connector (`postgres` catalog inspector, read-only queries); this is not a restricted Worker session. Deployed Worker SHA and application actor were not verified, so these observations are metadata checks, not deployed QA records.

| Check | Observation | Meaning / limit |
| --- | --- | --- |
| R2 bucket list | `brightpath-system-backups-test` and `brightpath-system-backups-staging` are distinct existing buckets | PASS: bucket existence/name separation |
| Test R2 managed domain | ID `056fbc486078453db7ae154b4714b78e`, public access disabled | PASS: r2.dev disabled |
| Test R2 custom domains | Empty | PASS: no custom public domain |
| Test Worker settings | `brightpath-attendance-test`, bindings `[]`, compatibility date `2026-10-23` | Live Worker differs from repository app configuration; no bound R2 or DB on the observed version. This does not verify its deployed code, routes or runtime behavior |
| Test Worker secret names | Empty list | PASS: no Worker secrets currently bound; no values requested |
| Test Worker cron schedules | Empty | PASS: no automatic cron on observed Worker |
| Test Hyperdrive | ID `355b4c451fc6461084d681e1bbaec672`, name `brightpath-test-db`, host `db.gglcsbjuctkumorhlqsw.supabase.co:5432`, database `postgres`, user `postgres` | Correct Test origin; **FAIL readiness**: owner credential remains. Password freshness and TLS enforcement not established |
| Test Supabase catalog | PG17.11; `brightpath`:32 tables, `drizzle`:1, `brightpath_test_bootstrap`:2; all have RLS; zero policies across these schemas; no `brightpath_test_runtime` role; 33 artifacts | Confirms bootstrap shape and runtime-role gap; does not establish normal runtime authorization |
| Test bootstrap receipt | project `gglcsbjuctkumorhlqsw`, digest `41070ffd9e3385acca3a6b5ce02ace46008541d8bb8cf197e89ea0ab77442ad3` | Matches pinned bootstrap plan |

The currently observed Worker has no R2 binding, so it cannot use a bound Teacher bucket. Repository configuration permits exactly the Test binding and forbids remote/extra bindings. Arbitrary Cloudflare API token scope, other deployments/versions, production account resources and broader provider identities remain **UNVERIFIED**. There is no claim of end-to-end live backup/restore isolation: no backup objects were touched. Production's repository hosting manifest has `r2: null`; this is source evidence only.

## Implemented source contracts

`lib/test-resource-boundaries.mjs` checks exact Test database/resource identities, rejects owner/elevated role attributes, validates Test backup keys, denies foreign restore metadata and payloads, and defines dedicated provider secret names. `testBackupBucket` guards `get`/`put` before storage calls. The recovery route uses it only in Test and requires a future reviewed `TEST_BACKUP_BUCKET_NAME`; today's exact config does not accept this new setting. Test restore checks source, path and payload before safety snapshots or journal writes. Teacher/Production paths retain existing behavior.

`lib/test-provider-plans.mjs` supplies pure, testable HTTP request plans for real vendor endpoints: Zoom one-off create/update/cancel/import; Google OAuth and isolated event create/update/cancel; one fixed smoke email to one allowlisted address. Plans validate a separately reviewed identity manifest and dedicated credentials, pin callback and vendor endpoints, forbid arbitrary payload/recipient/URL overrides, and require exact provider observations for existing resources. Calendar plans have no attendees and `sendUpdates=none`. No network executor is provided, so these plans cannot themselves mutate a provider.

**Prepared contracts are not a connected integration.** They are deliberately not imported by the application provider clients or Worker. There is no approved real identity manifest yet. No env flag makes Test application traffic, OAuth callbacks, email or cron work. A future reviewed adapter must fetch authoritative identities itself, validate tokens' issuer/audience/subject and verified account/host/calendar ownership, and persist mappings/operation receipts. Never accept `observed`, `reviewed`, actorRole or claim results from a browser/request body. These functions validate contracts, not authentication or secret provenance. An account-name prefix or nonempty secret is not proof of isolation.

The existing Zoom clients use generic `ZOOM_*` names and a cache keyed by account slot; Google uses generic `GOOGLE_*`, session-bound state and DB tokens; email has staging-only gates and several delivery call sites (`email-notifications`, `teacher-access-email`, `password-reset-email`, Zoom booking email). Do not alias live generic values into Test. Future adapter wiring must cover **all** these paths, OAuth token exchange/refresh/cache identity and direct Calendar DELETE paths, not only the new planner. Current blanket Worker quarantine protects these existing paths today.

`runTestJob` prepares single explicit Main Admin/manual execution with an injected atomic durable claim. It has no scheduler, route, retry loop or timer. The adapter must authenticate the real actor and implement durable claim/receipt storage. Claims survive uncertain outcomes; do not retry a create/send after timeout as though no side effect occurred. Cron stays empty; directly delivered Test scheduled events still return before touching dependencies.

## Test-only secret and configuration inventory

No values are supplied here. All names below are **future contracts**, not secrets to provision in this task. Today's `wrangler.test.jsonc` still has `secrets.required: []`.

| Setting | Scope and prerequisite |
| --- | --- |
| `TEST_ZOOM_ACCOUNT_ID`, `TEST_ZOOM_HOST_ID`, `TEST_ZOOM_CLIENT_ID`, `TEST_ZOOM_CLIENT_SECRET` | Dedicated Test account/app and host; independently compare protected identities. Server-to-server scopes only for reviewed operations. No second account until separately reviewed |
| `TEST_GOOGLE_CLIENT_ID`, `TEST_GOOGLE_CLIENT_SECRET`, `TEST_GOOGLE_ACCOUNT_SUB`, `TEST_GOOGLE_CALENDAR_ID` | Dedicated Test OAuth app, real subject and isolated secondary calendar; never `primary`; validated token issuer/audience/subject required |
| `TEST_GOOGLE_REDIRECT_URI` | Exact reviewed HTTPS origin + `/api/google-calendar/callback`; no Teacher/Production callback or arbitrary redirect |
| `TEST_RESEND_API_KEY` | Dedicated Test sending credential/domain; exact reviewed sender and individual recipient allowlist. No roster-derived bulk recipients |
| reviewed manifest | Test project/bucket, origin and protected origins, provider identities and protected identity lists, sender, approved recipients (1–10), `automaticCron:false`; stored in a future reviewed source change, never trusted from client data |
| `TEST_BACKUP_BUCKET_NAME` | Exact `brightpath-system-backups-test`, alongside actual R2 binding verification; source name alone cannot attest physical binding |
| Hyperdrive runtime password | Secret stored in Test Hyperdrive only, separately provisioned/authorized; never Worker `DATABASE_URL`, never bootstrap credential |
| `TEST_CLOUDFLARE_API_TOKEN`, `TEST_CLOUDFLARE_ACCOUNT_ID` | Existing GitHub `test` environment deployment contract; bucket/Worker-scoped authority must be independently reviewed. Do not reuse staging secrets |

Token storage, refresh and encryption-at-rest access reviews remain prerequisites. API vendor endpoints can be shared; unrestricted mutable identities cannot. No production recipient list, API override or webhook is needed for the prepared smoke plans.

## Regression scope

QA IDs: INF-01–04; REC-01–04; ZM-01/02/05/07/08; CAL-01–05; INV-02; AUTH-02/03; CLS-02/05; HIS-03; QR-01. These are acceptance IDs, not automatic staging PASS.

New tests cover missing/unsafe credentials, generic/live configuration, resource/project/role mismatch, non-Test R2 names and paths, restore payload source despite valid checksum, observed provider identity mismatches, email recipient denial, OAuth callback pinning, and durable single-job claims. The existing 36 isolation/quarantine tests remain mandatory. A disposable PGlite test replays the actual bootstrap and demonstrates that a non-owner with table grants still cannot use the RLS-protected application, and cannot read migration/receipt schemas, perform DDL or truncate. PGlite is not PG17 compatibility evidence.

## Pre-deployment checklist and ChatGPT Work handoff

1. Review this one Draft PR, full diff and CI. Resolve every FAIL/BLOCKED gate; no automatic merge. Confirm `main` hasn't changed relevant contracts.
2. Separately approve the DB authorization design in `test-runtime-role-proposal.md`. Do not switch Hyperdrive to a role that cannot run the application. Update bootstrap repeat-validation design before changing its strict ACL invariants.
3. Obtain separate Test-only provisioning authorization. Provision reviewed role/policies/credentials and dedicated provider identities. Verify scope and protected-resource deny controls. No live operation is authorized by this document.
4. Review and implement the complete provider adapter and durable operation receipts; integrate all outbound paths, use existing actor/session OAuth state, recheck account+host/calendar identity, handle timeout/unknown outcomes without duplicate creates. Reuse exact imported source identity; retain existing Class lifecycle semantics.
5. Verify real Test Hyperdrive origin, restricted authenticated role, actual DB project, TLS certificate/hostname policy, credential freshness and connection behavior. Connector catalog access does not prove Worker connectivity.
6. Independently inspect deployed Test bindings and SHA, token scope, R2 public policy and bucket names, all routes/public previews/queues/services and GitHub `test` environment protection settings. Metadata observed here is not deployment approval.
7. Keep `TEST_DEPLOYMENT_BLOCKED`, HTTP/scheduled quarantine, `workers_dev:false`, `preview_urls:false`, no production routes and empty cron. Any eventual change needs separate reviewed source and explicit authorization; no environment variable or approval flag bypass.
8. After separately authorized deployment, ChatGPT Work performs real QA on synthetic Test records only: Zoom create/read/update/cancel/import exact identities and no duplicate; Calendar session-bound OAuth, token subject/calendar/event create/update/cancel and duplicate counts; inbox delivery to approved addresses only; manual job repeat-denial; restore paths and authorized roles; Class V2/Attendance/history invariants. Do not use Teacher resources as negative mutation targets—prove denials before I/O.
9. Every live QA record must include environment, deployed SHA, authenticated role, MYT timestamp, exact steps, expected/observed behavior and sanitized provider/evidence references. Record PASS/FAIL/BLOCKED separately; previous SHA evidence is STALE. Keep provider IDs/tokens/PII out of logs and PRs.

Requirement confirmed → source prepared → PR/CI → separately authorized provisioning → separately reviewed deployment → real Test QA → release are distinct gates. **Next gate: human review only.**

## Executed local validation

Node v24.22.0 on Windows. Installed locked dependencies with `npm ci` after detecting stale dependencies from the initial older checkout. Git Bash was added to process PATH. Tracked fixture text was normalized locally to LF because existing import-stripping tests and bootstrap hashes reject CRLF; no line-ending-only changes are part of the diff. Local generated files, tool downloads and logs are ignored under `work/test-readiness/`.

| Gate | Result |
| --- | --- |
| New safety tests + existing isolation/quarantine + recovery/weekly-slot/Class V2 focused tests | **PASS 118/118**, zero failed/skipped |
| Existing isolation/quarantine tests | **PASS 36/36**, included above |
| `npm run check:test-config` | **PASS**, explicitly reports deployment BLOCKED |
| Full `npm test` including its build | **FAIL**: 2462 total, 2456 pass, 5 fail, 1 skip; test phase 344.032 seconds |
| Separate build | PASS; final result recorded in PR handoff |
| Lint | PASS, 0 errors, 2 existing warnings; `npm run lint -- --ignore-pattern work --ignore-pattern .playwright-mcp --ignore-pattern .vscode` excludes preserved local artifacts |
| `git diff --check` | PASS |
| Tracked files plus all new files conflict-marker scan | PASS |
| Live provider/staging runtime QA | **BLOCKED / NOT RUN**, requires future provisioning, adapter wiring, deployment and separate authorization |

All five full-suite failures independently reproduce on the untouched `3910c95...` main archive using the same locked dependencies and LF setup (51 tests:46 pass/5 fail). They are: missing SQLite CLI in that full run's PATH (`class-model-v2-foundation`); Windows PDF CMap/Chinese extraction (`report-design-runtime`); migration-runner child process status (`staging-migration-runner`); Windows Vite root/path resolution (`zoom-import-create-class-review`, `zoom-scheduling-board`). The SQLite fixture subsequently passed in the final 118-test focused run using an official SQLite3.54.1 CLI in ignored work files, verified against its published SHA3-256. The original full-suite failure is still reported as FAIL.

An earlier full run before local LF normalization failed extensively in existing source-transpilation fixtures; it is superseded by the complete 2462-test run above, not relabeled PASS. An optional `tsc --noEmit` also failed with diagnostics in other existing source files and preserved work archives; no successful typecheck is claimed. Required build and lint are separate gates.

## References

- [Cloudflare Worker best practices](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/)
- [PostgreSQL 17 row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html): non-owner roles without an applicable policy are default denied.
- [Google event creation](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) and [deletion](https://developers.google.com/workspace/calendar/api/v3/reference/events/delete)
- [Resend send-email API](https://resend.com/docs/api-reference/emails/send-email)
