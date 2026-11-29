import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PATCHES, applyPatches } from '../scripts/patch-wrangler-strict-r2.mjs';

const require = createRequire(import.meta.url);
const bundlePath = join(dirname(require.resolve('wrangler/package.json')), 'wrangler-dist/cli.js');

// Pulls Wrangler's own remote-binding mapper out of the installed (patched) bundle,
// so the test exercises the exact code that `deploy --strict` diffs against.
async function loadMapper() {
  const source = await readFile(bundlePath, 'utf8');
  const start = source.indexOf('function mapWorkerMetadataBindings(bindings) {');
  assert.ok(start >= 0, 'mapWorkerMetadataBindings not found in Wrangler bundle');
  const end = source.indexOf('\n}\n', start);
  const fn = source.slice(start, end + 2);
  const omit = source.slice(source.indexOf('function omitUndefined(obj) {'));
  const omitFn = omit.slice(0, omit.indexOf('\n}\n') + 2);
  return new Function(`${omitFn}\n${fn}\nreturn mapWorkerMetadataBindings;`)();
}

test('remote Durable Object binding without script_name/environment matches local config shape', async () => {
  const map = await loadMapper();
  const remote = map([{ type: 'durable_object_namespace', name: 'TEACHER_UPDATES', class_name: 'TeacherUpdates' }]);
  assert.deepEqual(remote.durable_objects, { bindings: [{ name: 'TEACHER_UPDATES', class_name: 'TeacherUpdates' }] });
  assert.deepEqual(Object.keys(remote.durable_objects.bindings[0]), ['name', 'class_name']);
});

test('remote Durable Object binding keeps real script_name and environment values', async () => {
  const map = await loadMapper();
  const remote = map([{ type: 'durable_object_namespace', name: 'DO', class_name: 'C', script_name: 'other', environment: 'staging' }]);
  assert.deepEqual(remote.durable_objects.bindings, [{ name: 'DO', class_name: 'C', script_name: 'other', environment: 'staging' }]);
});

test('remote R2 binding without jurisdiction still omits the key', async () => {
  const map = await loadMapper();
  const remote = map([{ type: 'r2_bucket', name: 'FILES', bucket_name: 'bucket' }]);
  assert.deepEqual(Object.keys(remote.r2_buckets[0]), ['binding', 'bucket_name']);
});

test('patcher is idempotent and fails loudly when Wrangler changes its source', () => {
  const pristine = PATCHES.map(p => p.original).join('\n');
  const once = applyPatches(pristine).output;
  assert.equal(once, PATCHES.map(p => p.patched).join('\n'));
  assert.equal(applyPatches(once).output, once);
  assert.throws(() => applyPatches(PATCHES[0].original), /wrangler_strict_patch_target_unexpected:Durable Object:0:0/);
});
