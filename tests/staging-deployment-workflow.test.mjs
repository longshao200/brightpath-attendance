import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/deploy-staging.yml", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const diagnostic = await readFile(new URL("../scripts/diagnose-staging-wrangler-config.mjs", import.meta.url), "utf8");

test("staging deployment runs only for main pushes or manual dispatch", () => {
  assert.match(workflow, /push:\s*\n\s+branches:\s*\n\s+- main/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
});

test("deployment follows install, lint, build, and test validation", () => {
  // The rendered-HTML tests consume dist/, so the build intentionally precedes the test suite.
  const commands = ["npm ci", "npm run lint", "npm run build", "node --test tests/*.test.mjs", "npm run deploy:staging"];
  let priorPosition = -1;
  for (const command of commands) {
    const position = workflow.indexOf(`run: ${command}`);
    assert.ok(position > priorPosition, `${command} must appear once and in the safe order`);
    priorPosition = position;
  }
  assert.match(workflow, /node-version: 24/);
  assert.match(workflow, /environment: staging/);
});

test("workflow can only invoke the explicit staging Wrangler configuration", () => {
  assert.equal(packageJson.scripts["deploy:staging"], "bash scripts/sites-env.sh -- wrangler deploy --config wrangler.staging.jsonc --strict");
  assert.doesNotMatch(workflow, /db:migrate|bootstrap:staging-admin|wrangler deploy(?!:staging)/);
  assert.doesNotMatch(workflow, /D1|production/i);
  assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflow, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
});

test("deployment diagnoses the canonical non-secret staging config before Wrangler", () => {
  assert.equal(packageJson.scripts["diagnose:staging-config"], "node scripts/diagnose-staging-wrangler-config.mjs");
  assert.ok(workflow.indexOf("npm run diagnose:staging-config") < workflow.indexOf("npm run deploy:staging"));
  assert.match(diagnostic, /wranglerVersion/);
  assert.match(diagnostic, /wrangler\.staging\.jsonc/);
  assert.match(diagnostic, /brightpath-attendance-staging/);
  assert.match(diagnostic, /SYSTEM_BACKUPS/);
  assert.match(diagnostic, /brightpath-system-backups-staging/);
  assert.doesNotMatch(diagnostic, /CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|CLIENT_SECRET|access_token/);
});
