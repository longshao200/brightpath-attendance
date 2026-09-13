import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/bootstrap-staging-admin.yml", import.meta.url), "utf8");
const script = await readFile(new URL("../scripts/bootstrap-staging-admin.mjs", import.meta.url), "utf8");

test("admin bootstrap workflow is manual-only and pinned to main", () => {
  assert.match(workflow, /^on:\s*\n\s+workflow_dispatch:\s*$/m);
  assert.doesNotMatch(workflow, /\bpush:|pull_request:|schedule:|workflow_run:/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /ref: main/);
});

test("admin bootstrap workflow is staging PostgreSQL only and never migrates or deploys", () => {
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /ENVIRONMENT: staging/);
  assert.match(workflow, /BRIGHTPATH_DATABASE: postgres/);
  assert.doesNotMatch(workflow, /db:migrate|wrangler|deploy|production|\bD1\b/i);
  assert.match(workflow, /bootstrap:staging-admin -- --non-interactive/);
});

test("workflow reads bootstrap credentials only from GitHub Secrets", () => {
  for (const secret of ["STAGING_DATABASE_URL", "STAGING_MAIN_ADMIN_PASSWORD", "STAGING_MAIN_ADMIN_RECOVERY_EMAIL"]) {
    assert.match(workflow, new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`));
  }
  assert.doesNotMatch(workflow, /echo|printenv|set -x/);
  assert.match(script, /Staging Main Admin bootstrap failed\./);
  assert.doesNotMatch(script, /stderr\.write\(`\$\{error/);
});

test("non-interactive failures do not print credentials", () => {
  const credentials = ["postgres://database-secret", "password-secret", "admin-secret@example.com"];
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/bootstrap-staging-admin.mjs", import.meta.url)), "--non-interactive"], {
    encoding: "utf8",
    env: {
      ...process.env,
      ENVIRONMENT: "production",
      BRIGHTPATH_DATABASE: "postgres",
      STAGING_DATABASE_URL: credentials[0],
      STAGING_MAIN_ADMIN_PASSWORD: credentials[1],
      STAGING_MAIN_ADMIN_RECOVERY_EMAIL: credentials[2],
    },
  });
  assert.notEqual(result.status, 0);
  for (const credential of credentials) assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(credential.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(result.stderr, /^Staging Main Admin bootstrap failed\.\n$/);
});

test("bootstrap implementation prevents duplicate Main Admin accounts", () => {
  assert.match(script, /pg_advisory_xact_lock/);
  assert.match(script, /SELECT id FROM accounts WHERE role='MAIN_ADMIN' LIMIT 1/);
  assert.match(script, /if \(existing\.rowCount > 0\)[\s\S]*?created: false/);
});
