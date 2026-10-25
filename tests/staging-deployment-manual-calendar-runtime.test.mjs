import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import yaml from 'js-yaml';
import { requireWorkerDatabaseIdentity, verifyStagingCalendarSchema } from '../scripts/verify-staging-calendar-schema.mjs';

const workflow = yaml.load(await readFile(new URL('../.github/workflows/deploy-staging.yml', import.meta.url), 'utf8'));
const job = workflow.jobs['validate-and-deploy'];
const commands = job.steps.filter(step => step.run && step.name !== 'Validate fixed SHA');
const expected = ['npm ci', 'npm run lint', 'npm run build', 'node --test tests/*.test.mjs', 'npm run diagnose:staging-config', 'npm run deploy:staging'];

// Execute parsed workflow commands through fake runners only. GitHub's default
// success() skips subsequent steps after failure; reject any custom override.
async function runWorkflow(run) {
  const executed = [];
  for (const step of job.steps) {
    assert.equal(step.if, undefined);
    assert.equal(step['continue-on-error'], undefined);
    if (!step.run || step.name === 'Validate fixed SHA') continue;
    executed.push(step.run);
    if (!await run(step)) break;
  }
  return executed;
}

test('manual teacher releases retain validation but never invoke Calendar database diagnostics', async () => {
  assert.equal(workflow.on.push, undefined);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.equal(job.environment, 'teacher-release');
  assert.match(job.if, /inputs.confirmation/);
  assert.deepEqual(commands.map(step => step.run), expected);
  for (const event of ['workflow_dispatch']) {
    const executed = await runWorkflow(async step => {
      assert.doesNotMatch(JSON.stringify(step), /STAGING_DATABASE_URL|calendar-scope|calendar-schema|verify-staging-calendar-schema|migrat/i);
      return true;
    });
    assert.deepEqual(executed, expected, event);
  }
});
for (const failed of expected.slice(0, -1)) {
  test(`failed ${failed} still blocks deployment`, async () => {
    const executed = await runWorkflow(async step => step.run !== failed);
    assert.deepEqual(executed, expected.slice(0, expected.indexOf(failed) + 1));
    assert.equal(executed.includes('npm run deploy:staging'), false);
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
