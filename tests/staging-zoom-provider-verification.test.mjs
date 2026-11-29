import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [script, workflow] = await Promise.all([
  readFile(new URL("../scripts/verify-staging-zoom-provider-identity.mjs", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/verify-staging-zoom-provider-identity.yml", import.meta.url), "utf8"),
]);

test("staging Zoom identity verification is aggregate-only and transactionally read-only", () => {
  assert.match(script, /BEGIN TRANSACTION READ ONLY/);
  assert.match(script, /ROLLBACK/);
  assert.doesNotMatch(script, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/i);
  assert.match(script, /GROUP BY provider_account_key,zoom_meeting_id HAVING COUNT\(\*\)>1/);
  assert.match(script, /WHERE disposition='LINKED' GROUP BY class_id HAVING COUNT\(\*\)>1/);
});

test("verification reports only counts, constraints, and secret binding names", () => {
  for (const name of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_ACCOUNT_2_ACCOUNT_ID", "ZOOM_ACCOUNT_2_CLIENT_ID", "ZOOM_ACCOUNT_2_CLIENT_SECRET", "ZOOM_ACCOUNT_3_ACCOUNT_ID", "ZOOM_ACCOUNT_3_CLIENT_ID", "ZOOM_ACCOUNT_3_CLIENT_SECRET"]) assert.match(script, new RegExp(name));
  assert.doesNotMatch(script, /console\.log\([^)]*(?:connectionString|apiToken)/);
  assert.match(script, /duplicateProviderIdentities/);
  assert.match(script, /duplicateLinkedClasses/);
  assert.match(script, /bookingAccountColumnNullable/);
});

test("manual workflow is staging-only and supplies read-only verifier credentials", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /node scripts\/verify-staging-zoom-provider-identity\.mjs/);
  assert.doesNotMatch(workflow, /deploy|migrate|wrangler/i);
});
