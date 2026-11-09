import assert from 'node:assert/strict';
export const countKeys = ['tests', 'passed', 'failed', 'skipped', 'cancelled', 'todo'];
export function verify(groups, expected) {
  const actual = groups.flat();
  assert.equal(new Set(actual).size, actual.length, 'Duplicate test file');
  assert.deepEqual([...actual].sort(), [...expected].sort(),
    'Test inventory changed. Run the complete local control and regenerate: see scripts/ci/README.md');
}
const ordered = values => values.map(v => `${v.file}:${v.name}`).sort();
export function validateResult(result, files, expectations, sha) {
  assert.equal(result.sha, sha, 'Wrong source SHA');
  assert.equal(result.exitCode, 0, 'Shard process failed');
  verify([result.files], files);
  verify([result.executed], files);
  verify([result.perFile.map(f => f.file)], files);
  for (const file of result.perFile) {
    for (const key of countKeys) assert.equal(file.counts[key], expectations.files[file.file][key],
      `${file.file}: unexpected ${key}; review tests/skips and regenerate expectations explicitly`);
  }
  for (const key of countKeys) assert.equal(result.counts[key], result.perFile.reduce((n, f) => n + f.counts[key], 0), `Inconsistent ${key} summary`);
  assert.deepEqual(ordered(result.skips), ordered(expectations.skips.filter(s => files.includes(s.file))), 'Unexpected skipped test identity');
}
export function validateShards(results, manifest, expectations, inventory, sha) {
  verify(manifest.shards, inventory);
  verify([Object.keys(expectations.files)], inventory);
  assert.equal(results.length, 2, 'Exactly two shard results required');
  assert.deepEqual(results.map(r => r.mode).sort(), ['0', '1'], 'Wrong or duplicate shard');
  for (const result of results) validateResult(result, manifest.shards[Number(result.mode)], expectations, sha);
  verify(results.map(r => r.executed), inventory);
}
