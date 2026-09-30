# Staging deployment configuration reconciliation

This runbook applies only to `brightpath-attendance-staging`. Never use the
commands below with a production Worker name or configuration.

## Local source-of-truth snapshot

| Setting | Local staging value | Source evidence | Classification |
| --- | --- | --- | --- |
| Worker | `brightpath-attendance-staging` | `wrangler.staging.jsonc` | Required |
| Worker URL | Workers.dev and preview URLs enabled | `wrangler.staging.jsonc` | Required |
| Compatibility | `2026-05-15`, `nodejs_compat` | `wrangler.staging.jsonc` | Required |
| Assets | `ASSETS` from `dist/client` | `wrangler.staging.jsonc` | Required |
| Hyperdrive | `HYPERDRIVE`, ID already committed in staging config | `wrangler.staging.jsonc` | Required |
| R2 | `SYSTEM_BACKUPS` → `brightpath-system-backups-staging` | system-recovery source and staging config | Required; do not remove |
| D1 | none | staging uses PostgreSQL through Hyperdrive | Intentionally absent |
| Cron | `*/5 * * * *` | reminder/materialization Worker handler | Required |
| Environment | `BRIGHTPATH_DATABASE=postgres`, `ENVIRONMENT=staging` | staging config | Required |
| Zoom secrets | `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` names only | staging config | Dashboard values must be preserved |
| Routes/services | none declared | staging config | Remote-only entries require investigation |
| Observability | enabled | staging config | Required |

The R2 binding is application-critical: the scheduled Worker and the protected
System Recovery endpoint both consume `env.SYSTEM_BACKUPS`. A remote R2 binding
with a different name, bucket, jurisdiction, or an additional remote-only R2
binding must not be overwritten until its purpose is identified.

### R2 field-level reconciliation

The installed Wrangler schema supports `binding`, `bucket_name`,
`preview_bucket_name`, `jurisdiction`, `remote`, and local-development options
for an R2 entry. Its deploy metadata uses `binding`, `bucket_name`, and
`jurisdiction`; `remote` is a local-development selector and is removed during
remote-config comparison.

The confirmed dashboard values settle the first two deployed fields:

| Deployed R2 field | Local | Confirmed remote | Result |
| --- | --- | --- | --- |
| `binding` | `SYSTEM_BACKUPS` | `SYSTEM_BACKUPS` | Match |
| `bucket_name` | `brightpath-system-backups-staging` | `brightpath-system-backups-staging` | Match |
| `jurisdiction` | omitted (Wrangler default) | not shown in the supplied dashboard binding summary | Unresolved |

The bucket's verified **Location** is `Asia-Pacific (APAC)`. Location is an R2
placement hint, not an R2 jurisdiction value. It does not justify adding
`jurisdiction = "apac"` (or any spelling of APAC) to the Worker binding.

### Wrangler 4.131.0 default-jurisdiction comparison

Inspection of the installed Wrangler 4.131.0 deployment code identified a
default-jurisdiction strict-comparison edge case:

1. Dashboard bindings are converted back to Wrangler configuration objects.
   The R2 converter always creates a `jurisdiction` property, even when the
   Dashboard API binding has no jurisdiction value; its value is then
   JavaScript `undefined`.
2. A locally parsed R2 object that omits `jurisdiction` has no such property.
3. Wrangler's bundled `json-diff` implementation compares object key presence,
   not only serialized JSON values. It therefore treats the remote-only
   `jurisdiction: undefined` key as a destructive deletion.
4. Strict non-interactive deployment correctly refuses that destructive diff.
5. JSON/JSONC cannot express JavaScript `undefined`. `null` is not a workaround:
   Wrangler rejects it because `jurisdiction`, when present, must be a string.

Wrangler 4.144.0 was also inspected and retains the same unconditional R2
conversion. Upgrading from 4.131.0 to 4.144.0 is therefore not an evidenced fix.

This explains the reported `r2_buckets` drift if the remote binding has the
default/omitted jurisdiction. It does **not** prove the remote API value because
the full remote binding response is still required to rule out a second R2
binding or a real jurisdiction value. Therefore do not add a guessed value such
as `default`, `eu`, `fedramp`, or `apac`. `preview_bucket_name` is not part of
the deployed production binding and cannot reconcile this strict deploy diff.

Before changing `wrangler.staging.jsonc`, capture the complete result of:

`GET /accounts/{account_id}/workers/services/brightpath-attendance-staging/environments/production/bindings`

For the `SYSTEM_BACKUPS` entry, record whether `jurisdiction` is absent, `null`,
or a string, and confirm whether any additional `r2_bucket` entry exists. If
`jurisdiction` is absent or null and there is no second binding, this is the
Wrangler comparison edge case above and there is no truthful configuration
field to add. Escalate the Wrangler defect rather than weakening `--strict` or
inventing R2 metadata.

## Safe drift inspection

Wrangler strict mode aborts only when deploying local configuration would
remove or modify remote configuration. Keep `--strict` enabled in CI. Do not
use `--no-strict`, and do not remove `--strict` from `deploy:staging`.

From an authorized interactive terminal with Cloudflare access:

1. Check out the exact commit intended for staging and run `npm ci` and
   `npm run build`.
2. Run `npx wrangler deploy --config wrangler.staging.jsonc` **without CI and
   without accepting the upload**. Wrangler prints the complete local/remote
   diff before its `Would you like to continue?` prompt.
3. Answer **No** to the upload prompt.
4. If Wrangler offers to update the local JSON/JSONC config with remote values,
   make that update only in a disposable branch or clean worktree. Review the
   resulting diff; do not deploy it automatically.
5. Classify every remote-only or modified binding as required, stale,
   intentionally dashboard-managed, or unknown. Unknown entries block deploy.
6. Add required configuration to `wrangler.staging.jsonc` using only the exact
   remote resource identifiers. Re-run `npm run deploy:staging`; strict mode
   must remain enabled.

Do not copy secret values into the config or the drift report. Worker secret
bindings are managed separately from plain `vars`; this repository declares
only their required names. Do not run `wrangler secret put`, `delete`, or
`bulk` as part of reconciliation.

## Post-deploy Zoom probe

After an authorized staging-only deployment, sign in to staging as the real
Main Admin with Teacher View off. From the staging browser console, run:

```js
await fetch("/api/internal/zoom-connectivity", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ confirmation: "RUN_ZOOM_CONNECTIVITY_TEST" }),
}).then(async (response) => ({ status: response.status, body: await response.json() }));
```

The endpoint is same-origin, Main-Admin-only, and staging-only. Record only its
sanitized response. If it reports `zoom_connectivity_cleanup_failed`, delete
only the returned exact test meeting ID and record the safe provider status and
code.
