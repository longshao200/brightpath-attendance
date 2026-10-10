# Staging Calendar schema identity gate investigation

Verified baseline: freshly fetched main `1d62425789f484c5c656e80a8e2132a8a435d1e1`, merge of #196. Read Actions run [186](https://github.com/longshao200/brightpath-attendance/actions/runs/38061837076), job 114241509798. No workflow rerun, migration, deployment or real provider operation was performed.

The job passed lint/build/tests/config verification and failed **before PostgreSQL connection**. The existing error is shared by three conditions: identity could not be checked; deployed HYPERDRIVE binding differs from wrangler.staging.jsonc; database connection identity differs from the Hyperdrive origin. The old log contains none of the component results. STAGING_DATABASE_URL was present (otherwise a different error is thrown). Its validity, Cloudflare read access, binding and origin equality are **BLOCKED / unconfirmed**, not established configuration faults or schema drift. Running migrations is not justified by this error.

The strict comparison checks lowercase host, explicit/default port 5432, database path and decoded username. A separate read role, pooler hostname or pooler port can fail even if an operator intends the same database. This patch does not relax or infer equivalence. Passwords are not compared. Both deployed-binding and origin checks must pass before read-only schema/journal verification.

## Safe diagnostics

The gate now emits only credential/config presence, HTTP status and comparison booleans; rejection uses fixed condition codes. It never logs account/binding IDs, connection values, fingerprints, raw API bodies, headers or fetch errors. The failure operation is correctly named `staging_calendar_schema_gate`, rather than `staging_postgres_migrate`. Missing configuration, failed reads or malformed results remain fail-closed. The workflow and its deployment ordering are unchanged.

| Rejection / diagnostic | Operator check |
| --- | --- |
| CLOUDFLARE_READ_CREDENTIALS_UNAVAILABLE | Repository Settings → Environments → **staging** → Environment secrets: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN. Workflow reads secrets, not Variables. Check environment overrides of repository-level secrets. |
| CLOUDFLARE_READ_HTTP_FAILED (401/403) | Token validity, account scope and read access to Workers bindings and Hyperdrive configuration. Deployment permission alone is not evidence of these reads. |
| CLOUDFLARE_READ_HTTP_FAILED (404) | Correct CLOUDFLARE_ACCOUNT_ID; staging Worker service/environment and configured Hyperdrive exist in that account. Status alone does not distinguish wrong account, missing resource or denied visibility. |
| DEPLOYED_HYPERDRIVE_BINDING_MISMATCH | Deployed **brightpath-attendance-staging** HYPERDRIVE binding must reference the ID in **wrangler.staging.jsonc**. The API's `production` environment belongs to this staging-named Worker; it is not the application's production Worker. |
| DATABASE_ORIGIN_IDENTITY_MISMATCH | **staging** environment secret STAGING_DATABASE_URL must match configured Hyperdrive origin host/port/database/user. Inspect only fields whose `*Matches` is false, privately. Do not paste credentials or full URLs into logs/issues. |
| HYPERDRIVE_ORIGIN_METADATA_UNAVAILABLE | Origin metadata/API result must provide host/database/user. Unsupported metadata cannot be treated as proof of identity. |
| Other fixed read/result conditions | Network/JSON/API shape unavailable; identity cannot be confirmed. Gate must remain blocked. |

Minimal further evidence: `staging_schema_identity` boolean/status output and fixed rejection code from an operator-authorized **standalone read-only gate**, without rerunning the deploy workflow. This investigation did not run it with staging credentials. Current historical logs cannot retrospectively recover the failed component. Correcting a secret or binding requires operator verification; no settings were changed here.

Tests use only fake Cloudflare GET responses. They cover matching identity, missing credentials, binding mismatch, individual host/port/database/user mismatches, HTTP denial/not-found/server failure, network/malformed JSON/missing origin, and secret-canary/whitelist checks. Existing fake database tests retain READ ONLY / ROLLBACK and schema/journal enforcement.

## Scoped deployment gate

The staging workflow now classifies the **complete push before→after diff**, then runs the unchanged read-only identity/schema gate only for Calendar/schema/migration dependencies. Both journals/migration directories, DB schema/adapter, Calendar runtime/API/UI modules, shared class mutation and Zoom booking/materialization paths, staging configuration, dependencies and gate/workflow scripts require the check. Other UI/report/search/documentation changes do not require this database check. Lint, build, automated tests and canonical staging config verification still run for every deployment.

The scope step and Actions summary visibly report `required` and a fixed reason, without reading database/Cloudflare credentials. Git diff includes deleted paths and both sides of renames; checkout fetches full history. Manual dispatch, missing/invalid push range, non-ancestor history, diff failure or mismatched checkout require the gate. Scope-step failure itself blocks deployment. There is no `continue-on-error` or unconditional deployment override; required gate failure still skips deploy. Add new Calendar dependencies to `scripts/staging-calendar-gate-scope.mjs` and its behavior tests.

This is a per-push change gate, not a claim that unrelated deployments repair an existing staging schema/identity problem. An unrelated follow-up push may deploy while that existing issue remains unresolved. Runtime booking `SCHEMA_NOT_READY` protection remains unchanged; affected Calendar operations must still report failure until schema readiness is established. A later authorized manual run performs the full gate. Do not rerun the deployment workflow merely to collect diagnostics; use the standalone read-only verification when authorized. No live migration or deployment was performed while implementing this scope change.
