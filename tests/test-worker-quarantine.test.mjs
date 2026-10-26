import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as testWebsitePolicy from '../lib/test-website-policy.mjs';

// Exercise the actual Worker entry with all dependencies replaced by tripwires.
const source = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const calls = [];
const handlerRequests = [];
const dependency = new Proxy({}, { get: (_, key) => {
  if (key === '__esModule') return true;
  if (key === 'default') return { fetch: async request => { handlerRequests.push(request); return new Response('existing handler'); } };
  return (...args) => { calls.push(args); throw new Error('Unexpected dependency call'); };
} });
const context = { exports: {}, require: path => path.endsWith('test-website-policy.mjs') ? testWebsitePolicy : dependency, Response, URL, console };
vm.runInNewContext(outputText, context);
const worker = context.exports.default;
const env = new Proxy({ ENVIRONMENT: 'test' }, { get(target, key) {
  if (key === 'ENVIRONMENT') return target[key];
  throw new Error(`Test accessed binding ${String(key)}`);
} });
const ctx = { waitUntil() { throw new Error('Test scheduled background work'); } };
for (const path of ['/', '/api/app', '/api/zoom-schedule', '/api/google-calendar/callback', '/_vinext/image', '/api/qr', '/api/updates']) {
  test(`Test quarantine blocks ${path} before bindings or provider calls`, async () => {
    const response = await worker.fetch(new Request(`https://test.invalid${path}`, { method: 'POST' }), env, ctx);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'TEST_SANDBOX_NOT_VERIFIED');
    assert.equal(calls.length, 0);
    assert.equal(handlerRequests.length, 0);
  });
}
test('manually delivered Test scheduled events do no work', async () => {
  await worker.scheduled({}, env, ctx);
  assert.equal(calls.length, 0);
});
test('teacher requests still reach the existing handler', async () => {
  const request = new Request('https://example.invalid/');
  const response = await worker.fetch(request, { ENVIRONMENT: 'staging' }, ctx);
  assert.equal(await response.text(), 'existing handler');
  assert.equal(handlerRequests[0], request);
});
