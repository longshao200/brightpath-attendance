import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import yaml from 'js-yaml';
import { checkTestConfig, checkTestHyperdriveOrigin } from '../scripts/check-test-deployment.mjs';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const config = JSON.parse(read('wrangler.test.jsonc'));
const teacher = JSON.parse(read('wrangler.staging.jsonc'));

test('test configuration permits only verified Test resources and no providers', () => checkTestConfig(config, teacher));
const mutations = {
  unknownHyperdrive: c => { c.hyperdrive[0].id = 'a'.repeat(32); },
  extraHyperdrive: c => { c.hyperdrive.push(c.hyperdrive[0]); },
  unknownBucket: c => { c.r2_buckets[0].bucket_name = 'another-bucket'; },
  remoteR2: c => { c.r2_buckets[0].remote = true; },
  providerCredential: c => { c.vars.ZOOM_CLIENT_SECRET = 'accidental-secret'; },
  teacherName: c => { c.name = teacher.name; },
  teacherHyperdrive: c => { c.hyperdrive = teacher.hyperdrive; },
  teacherR2: c => { c.r2_buckets = teacher.r2_buckets; },
  liveCallback: c => { c.vars.GOOGLE_CALENDAR_REDIRECT_URI = teacher.vars.GOOGLE_CALENDAR_REDIRECT_URI; },
  unknownLiveDatabase: c => { c.vars.DATABASE_URL = 'postgres://live.example/db'; },
  providerSecret: c => { c.secrets.required.push('ZOOM_CLIENT_SECRET'); },
  cron: c => { c.triggers.crons.push('* * * * *'); },
  routes: c => { c.routes = ['live.example/*']; },
  override: c => { c.env = { test: teacher }; },
  crossWorkerObject: c => { c.durable_objects.bindings[0].script_name = teacher.name; },
  publicPreview: c => { c.preview_urls = true; },
};
for (const [name, mutate] of Object.entries(mutations)) test(`rejects ${name}`, () => {
  const changed = structuredClone(config);
  mutate(changed);
  assert.throws(() => checkTestConfig(changed, teacher));
});
test('deployment is blocked even with arbitrary approval environment variables', () => {
  const result = spawnSync(process.execPath, ['scripts/deploy-test.mjs', '--config', 'wrangler.staging.jsonc'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8',
    env: { ...process.env, TEST_DEPLOYMENT_APPROVED: 'true' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TEST_DEPLOYMENT_BLOCKED/);
  assert.match(read('scripts/deploy-test.mjs'), /verifyTestReleaseEvidence\(evidence,sha\)/);
});
test('test workflow is manual, uses separate environment and test secrets only', () => {
  const workflow = yaml.load(read('.github/workflows/deploy-test.yml'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  const job = workflow.jobs['deploy-test'];
  assert.equal(job.environment, 'test');
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.equal(job.steps.at(-1).env.CLOUDFLARE_API_TOKEN, '${{ secrets.TEST_CLOUDFLARE_API_TOKEN }}');
  assert.equal(job.steps.at(-1).env.CLOUDFLARE_ACCOUNT_ID, '${{ secrets.TEST_CLOUDFLARE_ACCOUNT_ID }}');
  assert.match(job.steps.at(-1).run, /npm run deploy:test -- --release-sha/);
  assert.doesNotMatch(JSON.stringify(workflow), /deploy:staging|DATABASE_URL|ZOOM_|GOOGLE_|wrangler deploy|continue-on-error/);
});

test('teacher SHA gate accepts only a full immutable SHA before checkout', () => {
  const workflow = yaml.load(read('.github/workflows/deploy-staging.yml'));
  const steps = workflow.jobs['release-gate'].steps;
  assert.equal(steps[0].name, 'Validate fixed SHA');
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (id === 'release-gate') continue;
    assert.ok([job.needs].flat().includes('release-gate'), id);
    const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with.ref, '${{ inputs.release_sha }}', id);
  }
  for (const release of ['main', 'eaa80f4', '', 'a'.repeat(41), '$(exit 0)', 'a'.repeat(40)]) {
    const result = spawnSync('bash', ['-e', '-c', steps[0].run], {
      env: { ...process.env, RELEASE_SHA: release }, encoding: 'utf8',
    });
    assert.equal(result.status, release === 'a'.repeat(40) ? 0 : 1, release);
  }
});

const verifiedOrigin = {
  id: '355b4c451fc6461084d681e1bbaec672',
  origin: { host: 'db.gglcsbjuctkumorhlqsw.supabase.co', user: 'brightpath_test_runtime', database: 'postgres', port: 5432, scheme: 'postgres' },
};
test('origin verifier accepts the observed Test project only', () => checkTestHyperdriveOrigin(verifiedOrigin));
for (const [field, value] of Object.entries({host: 'db.other-project.supabase.co', user: 'postgres.other-project', database: 'teacher', port: 6543, scheme: 'mysql', service_id: 'unreviewed'})) {
  test('origin verifier rejects changed ' + field, () => {
    const changed = structuredClone(verifiedOrigin);
    changed.origin[field] = value;
    assert.throws(() => checkTestHyperdriveOrigin(changed));
  });
}
