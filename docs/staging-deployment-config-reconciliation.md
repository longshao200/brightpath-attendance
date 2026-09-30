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
