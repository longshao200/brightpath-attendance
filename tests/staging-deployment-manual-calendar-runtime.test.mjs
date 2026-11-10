import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import yaml from 'js-yaml';
import { spawnSync } from 'node:child_process';
import { requireWorkerDatabaseIdentity, verifyStagingCalendarSchema } from '../scripts/verify-staging-calendar-schema.mjs';

const workflow = yaml.load(await readFile(new URL('../.github/workflows/deploy-staging.yml', import.meta.url), 'utf8'));
const jobIds = Object.keys(workflow.jobs);
const validationJobs = ['release-gate', 'migration-install', 'test-shards', 'aggregate'];
const deployJob = workflow.jobs.deploy;
const verifyHead = 'test "$(git rev-parse HEAD)" = "$RELEASE_SHA"';
const expected = [verifyHead, 'npm ci', 'npm run build', 'npm run diagnose:staging-config', 'npm run deploy:staging'];

// Evaluate the parsed job-level `if` expressions with GitHub semantics: a job
// whose `if` has no status function implicitly requires success() of all needs.
function evaluate(expression, job, results, confirmation) {
  const needs = [job.needs ?? []].flat();
  const success = needs.every(id => results[id] === 'success');
  if (expression === undefined) return success;
  const usesStatus = /\b(success|always|failure|cancelled)\(\)/.test(expression);
  const js = expression
    .replace(/needs\.([\w-]+)\.result/g, (_, id) => JSON.stringify(results[id] ?? 'skipped'))
    .replace(/github\.ref/g, JSON.stringify('refs/heads/main'))
    .replace(/inputs\.confirmation/g, JSON.stringify(confirmation))
    .replace(/success\(\)/g, String(success))
    .replace(/always\(\)/g, 'true')
    .replace(/==/g, '===');
  assert.doesNotMatch(js, /[a-z]+\.[a-z]/i, `unmodelled expression ${expression}`);
  const value = Function(`return (${js});`)();
  return usesStatus ? value : success && value;
}

// Simulate the job graph. `outcomes` forces a validation job result when it runs;
// the aggregate's own require-step is executed for real via bash.
function runGraph(outcomes = {}, confirmation = 'RELEASE TEACHERS', deployStep = () => true) {
  const results = {};
  const deploySteps = [];
  for (const id of jobIds) {
    const job = workflow.jobs[id];
    if (!evaluate(job.if, job, results, confirmation)) { results[id] = 'skipped'; continue; }
    if (id === 'aggregate') {
      const require = job.steps[0];
      const env = { ...process.env, MIGRATION_STATUS: results['migration-install'], SHARD_STATUS: results['test-shards'] };
      const ok = spawnSync('bash', ['-e', '-c', require.run], { env }).status === 0;
      results[id] = ok ? (outcomes[id] ?? 'success') : 'failure';
    } else if (id === 'deploy') {
      results[id] = 'success';
      for (const step of job.steps) {
        assert.equal(step.if, undefined);
        assert.equal(step['continue-on-error'], undefined);
        if (!step.run) continue;
        deploySteps.push(step.run);
        if (!deployStep(step)) { results[id] = 'failure'; break; }
      }
    } else {
      results[id] = outcomes[id] ?? 'success';
    }
  }
  return { results, deploySteps };
}

test('manual teacher releases retain sharded validation but never invoke Calendar database diagnostics', () => {
  assert.equal(workflow.on.push, undefined);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.equal(deployJob.environment, 'teacher-release');
  assert.match(workflow.jobs['release-gate'].if, /inputs.confirmation/);
  assert.match(deployJob.if, /inputs.confirmation/);
  // The only permitted "migration" text is the Node 22 dependency-install check (npm ci only).
  const allowed = /migration-install|Validate migration dependency install \(Node 22\)|Use migration Node.js version|MIGRATION_STATUS/g;
  assert.deepEqual(workflow.jobs['migration-install'].steps.filter(step => step.run).map(step => step.run).slice(1), ['npm ci']);
  for (const job of Object.values(workflow.jobs)) {
    assert.doesNotMatch(JSON.stringify(job).replace(allowed, ''), /STAGING_DATABASE_URL|calendar-scope|calendar-schema|verify-staging-calendar-schema|migrat/i);
    for (const step of job.steps) assert.equal(step['continue-on-error'], undefined);
  }
  const { results, deploySteps } = runGraph();
  assert.deepEqual(Object.values(results), jobIds.map(() => 'success'));
  assert.deepEqual(deploySteps, expected);
});

test('wrong confirmation runs no validation or deployment job', () => {
  const { results, deploySteps } = runGraph({}, 'release teachers');
  assert.deepEqual(Object.values(results), jobIds.map(() => 'skipped'));
  assert.deepEqual(deploySteps, []);
});

for (const job of validationJobs) {
  for (const outcome of ['failure', 'cancelled']) {
    test(`${outcome} ${job} blocks deployment`, () => {
      const { results, deploySteps } = runGraph({ [job]: outcome });
      assert.notEqual(results.deploy, 'success');
      assert.deepEqual(deploySteps, []);
    });
  }
}

for (const failed of expected.slice(0, -1)) {
  test(`failed deploy-job step ${failed} still blocks deployment`, () => {
    const { deploySteps } = runGraph({}, 'RELEASE TEACHERS', step => step.run !== failed);
    assert.deepEqual(deploySteps, expected.slice(0, expected.indexOf(failed) + 1));
    assert.equal(deploySteps.includes('npm run deploy:staging'), false);
  });
}

test('schema diagnostic remains manually callable and rejects unconfirmed identity', () => {
  const logs = [];
  assert.throws(() => requireWorkerDatabaseIdentity({ checked: false }, (...args) => logs.push(args)), /IDENTITY_UNCHECKED/);
  assert.equal(logs[0][1].checked, false);
});

test('manual schema diagnostic stays read-only and rolls back missing-schema failure', async () => {
  const queries = [];
  const client = { query: async sql => {
    queries.push(sql);
    if (sql === 'SELECT hash FROM drizzle.__drizzle_migrations') throw new Error('QA missing schema');
    return { rows: [] };
  } };
  await assert.rejects(verifyStagingCalendarSchema(client, []), /QA missing schema/);
  assert.deepEqual(queries, ['BEGIN TRANSACTION READ ONLY', 'SELECT hash FROM drizzle.__drizzle_migrations', 'ROLLBACK']);
});
