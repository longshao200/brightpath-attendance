# Node22 migration dependency installation repair

Base: `23019585d746d0cbfb648df258a962079a2db20b`, clean preflight and successful
fresh fetch; branch `fix/migration-node22-lockfile`. Notion and merged #218 checked.

## Actual failure and reproduced cause

[Migration workflow38351378204](https://github.com/longshao200/brightpath-attendance/actions/runs/38351378204),
job115144328732, checked out that SHA. Logs show Node22.23.3/npm10.9.9, failed
`npm ci` with `Missing: @cloudflare/workers-types@4.20260702.1 from lock file`.
Migrate staging database was skipped. This proves that run did not migrate; it
does NOT prove any particular Staging relation is missing.

Top-level package.json and lock agree on workers-types^5.20261012.1 (resolved5.20261012.1).
Cloudflare vite-plugin1.37.1's locked nested Wrangler4.92.0 has optional peer
workers-types^4.20260515.1. Root5.x cannot satisfy that4.x range; the original
lock lacks its nested4.x peer resolution. lockfileVersion3 is readable by both
npm10 and11, but the resolver/ci validation behavior differs: actual fresh
Node22.23.3/npm10.9.9 reproduces the exact Actions failure; fresh Node24.19.0/
npm11.9.0 accepts the same old lock. The original generating npm version is not
recorded and is not inferred. Node22 satisfies the project's>=22.13.0 engine.
This is a missing transitive peer lock entry, not a direct manifest version mismatch.

## Minimal changes

- package-lock.json:9 lines for exactly one nested optional peer
  `@cloudflare/vite-plugin/node_modules/@cloudflare/workers-types`4.20260702.1.
  Generated with npm10 package-lock-only in a scratch copy and reviewed semantically:
  no existing package/version/integrity changes, removals or unrelated upgrades.
  package.json and migration workflow unchanged; no --legacy-peer-deps,
  --omit/--force or validation bypass.
- .github/workflows/validate.yml:PR-only Node22 installation job, the same22
  major and plain `npm ci` as migration workflow. No DB secret, migration,
  deployment or provider step. Existing Node24 lint/build/tests remain unchanged.

## Validation and boundaries

Fresh isolated installs: old Node22 FAIL; old Node24 PASS; repaired Node22 and
Node24 PASS, including the existing postinstall Wrangler strict-R2 patch.
Formal repaired checkout was also cleaned with Node22 `npm ci` (809 installed
packages,22s in this local environment). No install step ran migration.
Node22 related migration/inspection/baseline/strict-R2/permanent-safety focused
suite60/60; Node22 Worker build PASS; lint0 errors/2 inherited warnings.

An extra full-suite Node22 attempt had1253 pass/0fail/**20cancelled**, with pending
Promise/event-loop cancellation in existing background-timer tests. It is NOT
reported as PASS; no unrelated test/runtime change was made. The supported full
validation workflow runs Node24; its final full result is in evidence.json.
These are local checks, not a run of the external migration workflow. The new
Node22 PR install CI job supplies a safe external installation-only check.

## Database and deployment stages

User confirms #218's main SHA Worker deployment succeeded; no live Worker or
provider operation was initiated here. #218 validation38351176294 was directly
rechecked completed/success. The later migration run failed installation and
skipped migration, independently of Worker deployment.

The current environment has no configured Staging DB connection or Cloudflare
read identity. The existing read-only workerDatabaseIdentity helper returns
CLOUDFLARE_READ_CREDENTIALS_UNAVAILABLE; no database connection is attempted.
Actual deployed binding/origin,0022 migration journal,receipt relation and schema/
SELECT permissions: **NOT CHECKED / BLOCKED**, not assumed absent. Source0022 hash
is recorded in evidence.json for a future authorized read-only journal comparison.
No connection strings,credentials,Student names or identities are output.

The real25 Permanent Remove items remain UNCONFIRMED. #218 result verification,
permissions,receipts,90dayRecovery and deletion code are untouched. No retry,
splitting,Student/provider mutation,migration,merge or deploy. If subsequent
read-only evidence proves a DB change necessary, review binding identity,the
actual pending migration plan,backup/rollback and verification steps, then obtain
separate user authorization before any migration. This repair alone does not
resolve or prove the Staging receipt-access root cause.

Source/local and new CI status are recorded separately in GitHub/Notion. New
migration execution,Staging deployment and real Student QA: NOT RUN.
