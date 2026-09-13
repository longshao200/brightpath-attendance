import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/bootstrap-staging-admin.yml", import.meta.url), "utf8");

test("bootstrap workflow is manual, main-only, and protected by staging", () => {
  assert.match(workflow, /on:\s*\n\s+workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\b(?:push|pull_request|schedule):/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node-version: 24/);
});

test("bootstrap workflow passes non-interactive environment secrets", () => {
  for (const name of ["STAGING_DATABASE_URL", "STAGING_MAIN_ADMIN_PASSWORD", "STAGING_MAIN_ADMIN_RECOVERY_EMAIL"]) {
    assert.match(workflow, new RegExp(`${name}: \\$\\{\\{ secrets\\.${name} \\}\\}`));
  }
  assert.match(workflow, /ENVIRONMENT: staging/);
  assert.match(workflow, /BRIGHTPATH_DATABASE: postgres/);
});

test("bootstrap workflow does not deploy, migrate, or address production or D1", () => {
  assert.doesNotMatch(workflow, /deploy|migrat|wrangler|production|\bD1\b/i);
  assert.match(workflow, /run: npm run bootstrap:staging-admin/);
});
