# BrightPath deployment separation — Phase A proposal

Baseline verified from GitHub on 2026-10-23: main `eaa80f41969a1ea7224b561525fbdffdb41e6dfe`.
This is preparation, not authorization to merge, deploy, change Cloudflare, create resources, migrate or write teacher data.

## Audit and current risk

The teacher-facing Worker is **brightpath-attendance-staging**. The name does not make it disposable staging.
At baseline `.github/workflows/deploy-staging.yml` runs on every main push and manual dispatch (manual dispatch has no branch gate), uses GitHub Environment `staging`, and executes install → lint → build → tests → config diagnostic → `deploy:staging`. No path filter protects documentation/configuration merges. Concurrency queues releases; it does not prevent them. A draft PR is not an isolation boundary for external deployment integrations.

`deploy:staging` calls `scripts/sites-env.sh` then Wrangler with explicit `wrangler.staging.jsonc --strict`. The wrapper sets local tool directories and does not change target resources. Build uses bounded vinext/Vite and `vite.config.ts` local placeholder bindings; it does not deploy. Postinstall/pretest patch Wrangler R2 normalization locally. No deployment scripts were added to install/build/test hooks.

Canonical teacher configuration remains unchanged: Hyperdrive `47275361c2aa4fdfb4a511c87c4e45c5`, R2 `brightpath-system-backups-staging`, teacher Google OAuth client/callback, self-scoped `TeacherUpdates` Durable Object, every-minute cron. Worker-required secrets: `GOOGLE_CLIENT_SECRET`, `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, and the three `ZOOM_ACCOUNT_2_*` equivalents. These are Worker secrets, not a reason to copy them into Actions or test.

Actions deployment references `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Other baseline workflows are manual only: migration, migration-history baseline, Main Admin bootstrap, migration inspection, Zoom identity verification. They reference `STAGING_DATABASE_URL`, staging admin password/recovery email and/or Cloudflare credentials. Some write teacher data: never dispatch them as part of this cutover. PR validation only installs, lints, builds and tests; no deployment command or secrets. There are no other checked-in automatic deployment workflows at baseline.

GitHub CLI environment/workflow metadata reads returned **Forbidden**. Actual Environment reviewer rules, prevent-self-review/admin bypass, branch restrictions, repository/org secret inheritance, workflow enabled state, recent queued/running jobs and external webhook/Cloudflare Workers Builds branch/PR triggers are **UNVERIFIED**. Secret values were not read. Repository YAML establishes a main-push deployment path, not actual current deployment/run status. Do not claim existing approval protection. No remote push or Draft PR until an authorized operator verifies that neither event can deploy teachers, including external integrations.

## Proposed source changes

* Replace main-push teacher deployment with manual dispatch from main, exact 40-character SHA input and `RELEASE TEACHERS` confirmation, checkout of that SHA, unchanged validation and explicit teacher config. Use a separately protected `teacher-release` Environment. This Environment and its credentials must be configured before enabling manual releases; a name alone does not enforce approval. A reviewed SHA may be older than main for rollback. Review its scripts/config too: source checkout executes that SHA's code.
* Add separate `wrangler.test.jsonc`, manual-only workflow and `test` Environment reference. Only `TEST_CLOUDFLARE_API_TOKEN`/`TEST_CLOUDFLARE_ACCOUNT_ID` secret names are referenced. No DB/provider secret upload, migrations, remote bindings, inherited teacher config, callback URLs, Hyperdrive IDs or R2 buckets. Public workers.dev and previews are off. Durable Objects are self-scoped to the test Worker; its migration tag is a Worker namespace declaration, not a Supabase migration.
* `npm run check:test-config` enforces the Phase A allowlist; `npm run deploy:test` always throws before any subprocess/API call. There is deliberately no environment-variable unlock. It is a blocked command, not a deployable environment. A later reviewed Phase C/D implementation must replace the gate with an explicit `wrangler deploy --config wrangler.test.jsonc --strict` invocation, reject CLI overrides, validate isolated resource identities and use an approved fixed SHA. Never use the default/generated build config for deployment.
* Mutation tests reject teacher name, resource IDs, callbacks, unknown database URL, provider secrets, cron, routes, environment overrides and cross-Worker Durable Objects. Tests cannot prove a newly assigned Hyperdrive's origin or credential ownership: that needs provider-side evidence.

## Exact cutover order and approval gates

### Phase A — audit and prepare, no deployment

Review this branch and local validation. Before any remote branch push/PR, obtain read-only confirmation of GitHub and Cloudflare/external build triggers for branch pushes and PR events. If safe, push only the task branch and open Draft PR; do not merge. This preparation does not disable baseline main auto-deploy.

### Phase B — protect teachers, explicit user approval required

1. Freeze merges/main pushes and coordinate authorized maintainers. Identify current deployed Worker version ID, deployed source SHA and a known-good rollback version without changing runtime; do not assume main is deployed.
2. **Before merging this PR**, an approved operator disables the current `deploy-staging.yml` workflow in GitHub Actions (Actions → workflow → Disable workflow; API equivalent `PUT /repos/longshao200/brightpath-attendance/actions/workflows/deploy-staging.yml/disable`). This administrative step is not performed here. Verify state `disabled_manually` by readback.
3. Inspect queued, waiting, requested, pending and running workflow runs. Disabling does not cancel existing jobs. With approval cancel pending deployment runs, verify completion/cancellation, and stop if a running job may already be deploying. Never race a merge against an in-flight deploy.
4. Audit/disable any independent teacher deployment path (Cloudflare Workers Builds, GitHub Apps/webhooks, other release tooling) under explicit approval. Do not alter live bindings, secrets, schedules or databases. Confirm nothing deploys on the preparation branch/PR/main merge.
5. Create/protect `teacher-release` Environment: required independent reviewers, prevent self-review, restrict main workflow dispatch, disable bypass where supported; verify protections actually work for this repo/plan. Scope deployment credentials to the intended account/resources and store at Environment scope; audit repo/org fallback credentials. Do not revoke existing runtime secrets or disrupt teachers. No test credential may authorize teacher deployment; if provider token granularity cannot enforce this, use a separate account or equivalent enforced boundary.
6. Only after readback and review, separately approve merge of source changes. Keep the workflow disabled during merge. Verify merged workflow has no push trigger and exact expected diff. Then explicitly approve re-enabling the manual-only teacher workflow. Re-enabling is separate from dispatching it. Existing runtime continues serving throughout.

### Phase C — isolated resources, separate authorization

Create a fresh test DB/Supabase project (not another schema on the teacher DB), least-privilege DB role, fresh Hyperdrive to that origin, and a fresh R2 bucket. No live records/backups, tokens, user sessions, provider mapping IDs or calendar links may be copied; synthetic seed only. No teacher migrations/records are touched by this task. Record non-secret origin/project/resource identities and verify they differ from all known live resources, including dashboard-only bindings. Configure test-only account/token and Environment reviewers before adding secrets. Audit token permission boundaries rather than relying on `TEST_` names.

Use separate Zoom sandbox accounts/apps, Google OAuth project/client with only a test callback, test calendars/users, email sandbox/allowlisted recipients and fresh app secrets. Initially provider credentials remain absent and crons empty. Verify manual provider endpoints fail safely without credentials and that synthetic DB has no provider tokens/identifiers. Keep public routes off until approved access control is ready. Do not treat a config-only `ENVIRONMENT=test` as a global provider kill switch.

Actual call sites: `worker/index.ts` scheduled handler auto-finalizes attendance before checking environment; reminders/materialization/recovery are staging-gated. `lib/email-notifications.ts` rejects non-staging notifications; Google OAuth and Zoom routes read runtime credentials independently. Therefore empty cron removes scheduled invocation but does not disable provider actions through HTTP. `test` is intentionally distinct from staging; parity of staging-gated functions is not claimed. Verify safe provider failure behavior/access restrictions before deployment; a future parity design needs its own reviewed scope. No application behavior is changed here.

Review resource evidence and update allowlist/config in a separate PR. Keep the hard deployment block until all checks, callback ownership, cron behavior and credential boundaries are approved. Boolean attestations alone are insufficient.

### Phase D — first test-only deployment, explicit approval

Review fixed source SHA/config hash, isolated Hyperdrive origin, R2, Worker secret names/ownership, empty crons, provider failure behavior, access control and rollback. Replace hard gate only through review. Deploy exclusively to `brightpath-attendance-test` with explicit config; no migrations/provider calls bundled with deploy. Read back test bindings, version/SHA, routes, secrets' names and cron; prove teacher version/bindings did not change. Record evidence; stop on mismatch.

### Phase E — QA

Use synthetic users/data. Execute INF-01..04, RF-03, REC-01..04; conditionally ZM-06, CAL-03, INV-02 after sandbox authorization. Preserve Class Model V2, stable slot identity, attendance history, Zoom exact account+meeting mappings, Calendar ownership and permissions. Bind evidence to test deployed SHA, role, Malaysia timestamp, observed/expected and provider sandbox identity. Current runtime/provider status is BLOCKED/NOT RUN, not PASS. Hand off real QA to ChatGPT Work; Notion evidence writeback pending final review, no business-rule changes.

### Phase F — manual teacher release after separate approval

Confirm test QA, reviewed teacher SHA and unchanged approved teacher config. Capture current Worker version ID/source SHA and rollback readiness first. Dispatch manual teacher workflow from main with full SHA and exact confirmation; independent Environment reviewer approves that SHA and run. Do not migrate DB or rewrite mappings during deployment. Verify teacher smoke checks/history and provider identities after release.

Rollback requires separate explicit incident approval: use the captured known-good Cloudflare version with explicit teacher config (`wrangler rollback <KNOWN_GOOD_VERSION_ID> --config wrangler.staging.jsonc`) after checking CLI support/version compatibility, or re-run manual release of the reviewed known-good source SHA if bindings/assets/DO compatibility require it. Worker rollback does not restore DB, provider state or every resource/config change; never restore teacher data as an automatic rollback. Stop and review if schema/DO changes make rollback unsafe. No rollback command is run in Phase A.

## Phase A local validation

Focused deployment checks: 27 assertions/tests PASS (15 isolation/SHA tests, 4 workflow tests, 8 manual release/runtime tests). Test config passes the installed Wrangler JSON schema. `check:test-config` PASS; `deploy:test` exits 1 with `TEST_DEPLOYMENT_BLOCKED` as intended, before any remote call. Full lint PASS (0 errors, two existing warnings in app/page.tsx and components/zoom-import.tsx); changed JavaScript lint PASS. Separate `npm run build` PASS after restoring locked dependencies with `npm ci`. `git diff --check` and repository/changed-file conflict-marker scans PASS. No dependency or lockfile change.

Initial full test attempt failed build due to missing local exceljs; restoring locked dependencies resolved the build. A sandboxed full suite stalled and was stopped. A subsequent bounded full `npm test` run exercised real runtime tests but encountered the pre-existing SQLite migration test's missing `sqlite3` executable (`ENOENT`). Package installation is blocked by system permissions and the configured snapshot mirror's proxy denial. The bounded full run exited 124 at 360 seconds before final totals, after reaching Zoom regressions. Full-suite validation is INCOMPLETE/FAIL, not PASS; the observed test failure is the missing SQLite executable. Re-run the full suite in CI/a prepared environment with sqlite3 and adequate runtime before approving merge. Real test/teacher/provider QA remains NOT RUN/BLOCKED. No CI run, remote push, Draft PR, merge or deployment is claimed.

## 2026-10-23 follow-up — disabled-workflow verification and local prerequisites

The user reports manually disabling `Validate and deploy staging`. A fresh `git fetch origin main` still resolves to `eaa80f41969a1ea7224b561525fbdffdb41e6dfe`. Independent GitHub API reads of `actions/workflows/deploy-staging.yml` and `actions/runs?per_page=100` both return **Forbidden**. The connected GitHub tool returned an empty workflow-run list for that SHA only; this does not establish global queue state or `disabled_manually`. External deployment integrations also remain unverified. Consequently no branch push or Draft PR is permitted by the safety condition yet. Disabling a workflow does not itself cancel an already pending/running release.

SQLite was repaired without system installation: official Debian trixie metadata and `sqlite3`/`libsqlite3-0` 3.46.1-7+deb13u2 packages were downloaded from deb.debian.org, package SHA-256 digests verified, and packages extracted under `/tmp/brightpath-sqlite/root`. Run tests with `PATH=/tmp/brightpath-sqlite/root/usr/bin:$PATH`; this is a local prerequisite, not a repository dependency change. Spawning the CLI requires the local execution permission used for the full suite. The previously failing Class Model V2 regression now passes all 5 tests. Only temporary synthetic test fixtures are exercised; no application database or provider is accessed.

Deployment focused checks: 27/27 PASS. Lint PASS (0 errors, same two existing warnings). Installed Wrangler schema validation PASS. Diff and tracked conflict-marker scan PASS. The hard test deployment block and source deployment restrictions remain unchanged. Runtime/provider QA and CI are separate and remain NOT RUN.

Final follow-up full validation: `PATH=/tmp/brightpath-sqlite/root/usr/bin:$PATH timeout 1200s npm test` exited 0. **2,234 tests passed, zero failures, cancellations or skips** (362.7 seconds for tests), including successful build. This supersedes the earlier incomplete full-suite result. No source guardrail changes were needed. Remote push/Draft PR remain BLOCKED by unavailable workflow-state/global-queue and external-trigger verification, not by tests. No workflow was dispatched, and no Cloudflare/live database configuration was modified.
