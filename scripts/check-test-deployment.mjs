import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { TEST_WEBSITE_ORIGIN } from '../lib/test-website-policy.mjs';

// Phase C exact resource allowlist; deployment remains independently blocked.
// No environment variable or workflow input can unlock this policy.
// Accept only the directly verified Test origin. Pooler/custom origins require review.
export function checkTestHyperdriveOrigin(metadata) {
  assert.equal(metadata.id, '355b4c451fc6461084d681e1bbaec672');
  assert.deepEqual(metadata.origin, {
    host: 'db.gglcsbjuctkumorhlqsw.supabase.co', user: 'brightpath_test_runtime',
    database: 'postgres', port: 5432, scheme: 'postgres',
  });
}

export function checkTestConfig(config, teacher) {
  const serialized = JSON.stringify(config).toLowerCase();
  const protectedValues = [teacher.name, ...teacher.hyperdrive.map(r => r.id),
    ...teacher.r2_buckets.map(r => r.bucket_name), ...Object.values(teacher.vars).filter(v => String(v).startsWith('https://') || String(v).endsWith('.apps.googleusercontent.com'))];
  for (const value of protectedValues) assert.ok(!serialized.includes(String(value).toLowerCase()), 'Teacher resource in test configuration');
  assert.equal(config.name, 'brightpath-attendance-test');
  assert.equal(config.main, 'dist/server/index.js');
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.vars, { BRIGHTPATH_DATABASE: 'postgres', ENVIRONMENT: 'test', APPLICATION_VERSION: 'test-website-build-required', TEST_WEBSITE_ORIGIN,
    TEST_SUPABASE_PROJECT_REF:'gglcsbjuctkumorhlqsw',TEST_HYPERDRIVE_ID:'355b4c451fc6461084d681e1bbaec672',TEST_BACKUP_BUCKET_NAME:'brightpath-system-backups-test' });
  assert.deepEqual(config.hyperdrive, [{ binding: 'HYPERDRIVE', id: '355b4c451fc6461084d681e1bbaec672' }]);
  assert.deepEqual(config.r2_buckets, [{ binding: 'SYSTEM_BACKUPS', bucket_name: 'brightpath-system-backups-test' }]);
  assert.deepEqual(config.secrets, { required: ['TEST_RUNTIME_SQL_SIGNING_KEY'] });
  assert.deepEqual(config.triggers, { crons: [] });
  const allowed = ['$schema', 'name', 'main', 'compatibility_date', 'compatibility_flags', 'workers_dev', 'preview_urls', 'no_bundle', 'assets', 'hyperdrive', 'r2_buckets', 'vars', 'secrets', 'durable_objects', 'migrations', 'triggers', 'observability', 'rules'];
  assert.ok(Object.keys(config).every(key => allowed.includes(key)), 'Unreviewed test binding, route or environment override');
  for (const key of ['compatibility_date', 'compatibility_flags', 'no_bundle', 'assets', 'durable_objects', 'migrations', 'observability', 'rules']) {
    assert.deepEqual(config[key], teacher[key], `Unexpected ${key} override`);
  }
}

export function readAndCheckTestConfig() {
  const read = name => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
  checkTestConfig(read('wrangler.test.jsonc'), read('wrangler.staging.jsonc'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  readAndCheckTestConfig();
  console.log('Test resources isolated; deployment requires reviewed SHA, successful CI and live security preflight.');
}
