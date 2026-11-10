import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import yaml from "js-yaml";

const workflow = await readFile(new URL("../.github/workflows/deploy-staging.yml", import.meta.url), "utf8");
const parsed = yaml.load(workflow);
const jobs = parsed.jobs;
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const diagnostic = await readFile(new URL("../scripts/diagnose-staging-wrangler-config.mjs", import.meta.url), "utf8");
const runs = job => job.steps.filter(step => step.run).map(step => step.run.trim());

test("teacher deployment requires manual dispatch, confirmation and fixed SHA in every job", () => {
  assert.doesNotMatch(workflow, /push:|pull_request_target:|workflow_run:/);
  assert.match(workflow, /inputs.confirmation == 'RELEASE TEACHERS'/);
  assert.match(workflow, /github.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
  assert.deepEqual(parsed.concurrency, { group: "brightpath-staging-deployment", "cancel-in-progress": false });
  for (const [id, job] of Object.entries(jobs)) {
    if (id === "release-gate") continue;
    const index = job.steps.findIndex(step => step.uses?.startsWith("actions/checkout@"));
    assert.ok(index >= 0, `${id} checks out source`);
    assert.equal(job.steps[index].with.ref, "${{ inputs.release_sha }}", `${id} tests the exact release SHA`);
    assert.equal(job.steps[index].with["persist-credentials"], false, id);
    assert.equal(job.steps[index + 1].run, 'test "$(git rev-parse HEAD)" = "$RELEASE_SHA"', `${id} verifies HEAD`);
    assert.equal(job.steps[index + 1].env.RELEASE_SHA, "${{ inputs.release_sha }}", id);
  }
});

test("deployment waits for Node 22 install, both Two-Shard CI V2 shards and the aggregate", () => {
  assert.deepEqual(Object.keys(jobs), ["release-gate", "migration-install", "test-shards", "aggregate", "deploy"]);
  const migration = jobs["migration-install"];
  assert.equal(migration.steps.find(step => step.uses?.startsWith("actions/setup-node@")).with["node-version"], 22);
  assert.deepEqual(runs(migration).slice(1), ["npm ci"]);

  const shards = jobs["test-shards"];
  assert.deepEqual(shards.strategy.matrix.shard, ["0", "1"]);
  assert.equal(shards.strategy["fail-fast"], false);
  assert.equal(shards.steps.find(step => step.uses?.startsWith("actions/setup-node@")).with["node-version"], 24);
  // Same validation sequence as validate.yml: build precedes tests because rendered-HTML tests consume dist/.
  const shardRuns = runs(shards);
  const order = ["npm ci", "node scripts/ci/benchmark.mjs verify", "git diff --check", "npm run lint", "npm run build",
    "/usr/bin/time -v -o validation-resources.txt node scripts/ci/benchmark.mjs '${{ matrix.shard }}'"];
  let prior = -1;
  for (const command of order) {
    const position = shardRuns.findIndex(run => run.startsWith(command));
    assert.ok(position > prior, `${command} must run in the safe order`);
    prior = position;
  }
  assert.match(shardRuns.join("\n"), /node --test scripts\/ci\/validation-contract.test.mjs/);
  assert.match(shardRuns.join("\n"), /<<<<<<< \|=======\|>>>>>>> /);
  assert.doesNotMatch(workflow, /node --test tests\/\*\.test\.mjs/, "no single-process full suite");
  assert.ok(shards["timeout-minutes"] <= 25);

  const aggregate = jobs.aggregate;
  assert.deepEqual(aggregate.needs, ["release-gate", "migration-install", "test-shards"]);
  assert.match(runs(aggregate)[0], /test "\$MIGRATION_STATUS" = success\s+test "\$SHARD_STATUS" = success/);
  const verifyRun = runs(aggregate).find(run => run.includes("benchmark.mjs aggregate"));
  assert.match(verifyRun, /release-validation-shard-0\/validation-results\/result.json collected\/release-validation-shard-1\/validation-results\/result.json/);
  assert.match(verifyRun, /sourceSha!==process.env.RELEASE_SHA/);

  const deploy = jobs.deploy;
  assert.deepEqual(deploy.needs, ["release-gate", "migration-install", "test-shards", "aggregate"]);
  for (const need of deploy.needs) assert.match(deploy.if, new RegExp(`needs\\.${need}\\.result == 'success'`));
  assert.doesNotMatch(deploy.if, /always\(\)|cancelled\(\)|failure\(\)/);
  assert.deepEqual(runs(deploy).slice(1), ["npm ci", "npm run build", "npm run diagnose:staging-config", "npm run deploy:staging"]);
});

test("only the final deploy job may use the release environment and Cloudflare secrets", () => {
  assert.equal(packageJson.scripts["deploy:staging"], "bash scripts/sites-env.sh -- wrangler deploy --config wrangler.staging.jsonc --strict");
  assert.doesNotMatch(workflow, /db:migrate|bootstrap:staging-admin|wrangler deploy(?!:staging)/);
  assert.doesNotMatch(workflow, /D1|production/i);
  assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflow, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.equal(jobs.deploy.environment, "teacher-release");
  for (const [id, job] of Object.entries(jobs)) {
    if (id === "deploy") continue;
    assert.equal(job.environment, undefined, id);
    assert.doesNotMatch(JSON.stringify(job), /secrets\.|deploy:staging|CLOUDFLARE/, id);
  }
  const secretSteps = jobs.deploy.steps.filter(step => /secrets\./.test(JSON.stringify(step)));
  assert.deepEqual(secretSteps.map(step => step.run), ["npm run deploy:staging"]);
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
