import assert from 'node:assert/strict';
import test from 'node:test';
import { workerDatabaseIdentity } from '../scripts/inspect-staging-migration-state.mjs';
import { requireWorkerDatabaseIdentity } from '../scripts/verify-staging-calendar-schema.mjs';

const connection = 'postgres://qa_reader:secret-canary@qa-origin.invalid:5432/qa_database';
const origin = { host: 'qa-origin.invalid', port: 5432, database: 'qa_database', user: 'qa_reader' };
async function identity({ env = { CLOUDFLARE_ACCOUNT_ID: 'account-canary', CLOUDFLARE_API_TOKEN: 'token-canary' }, binding = 'binding-canary', originOverride = {}, status = 200, malformed = false, failFetch = false } = {}) {
  let calls = 0;
  const result = await workerDatabaseIdentity(connection, {
    env, config: { hyperdrive: [{ binding: 'HYPERDRIVE', id: 'binding-canary' }] },
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(options.method, undefined); // default GET only
      assert.equal(options.headers.authorization, 'Bearer token-canary');
      if (failFetch) throw new Error(connection + ' token-canary');
      return { ok: status === 200, status, json: async () => {
        if (malformed) throw new Error(connection);
        return { success: true, result: url.endsWith('/bindings') ? [{ name: 'HYPERDRIVE', type: 'hyperdrive', id: binding }] : { origin: { ...origin, ...originOverride } } };
      } };
    },
  });
  const logs = [];
  const check = () => requireWorkerDatabaseIdentity(result, (...args) => logs.push(args));
  return { result, calls, logs, check };
}
function privateLogs(logs) {
  const text = JSON.stringify(logs);
  for (const value of ['qa-origin.invalid', 'qa_database', 'qa_reader', 'secret-canary', 'token-canary', 'account-canary', 'binding-canary', 'Fingerprint']) assert.equal(text.includes(value), false, value);
}

test('matching account/binding/origin passes without exposing connection values', async () => {
  const h = await identity(); h.check(); assert.equal(h.calls, 2);
  assert.equal(h.result.diagnostic.userMatches, true); privateLogs(h.logs);
});
test('missing Cloudflare environment credentials blocks without requests', async () => {
  for (const env of [{}, { CLOUDFLARE_ACCOUNT_ID: 'account-canary' }, { CLOUDFLARE_API_TOKEN: 'token-canary' }]) {
    const h = await identity({ env }); assert.throws(h.check, /CLOUDFLARE_READ_CREDENTIALS_UNAVAILABLE/); assert.equal(h.calls, 0); privateLogs(h.logs);
  }
});
test('binding mismatch blocks even when all database identity fields match', async () => {
  const h = await identity({ binding: 'wrong-binding' }); assert.throws(h.check, /DEPLOYED_HYPERDRIVE_BINDING_MISMATCH/); assert.equal(h.result.migrationAndWorkerDatabaseMatch, true); privateLogs(h.logs);
});
for (const [field, value] of Object.entries({ host: 'different.invalid', port: 6543, database: 'different_database', user: 'different_reader' })) {
  test(`exact origin ${field} mismatch blocks and identifies field only`, async () => {
    const h = await identity({ originOverride: { [field]: value } }); assert.throws(h.check, /DATABASE_ORIGIN_IDENTITY_MISMATCH/);
    assert.equal(h.result.diagnostic[`${field}Matches`], false); privateLogs(h.logs);
  });
}
test('Cloudflare HTTP denial is diagnostic and cannot pass gate', async () => {
  for (const status of [401, 403, 404, 500]) {
    const h = await identity({ status }); assert.throws(h.check, /CLOUDFLARE_READ_HTTP_FAILED/); assert.equal(h.result.diagnostic.hyperdriveHttpStatus, status); privateLogs(h.logs);
  }
});
test('network, malformed JSON and missing origin fail closed without raw errors', async () => {
  for (const options of [{ failFetch: true }, { malformed: true }, { originOverride: { user: null } }]) {
    const h = await identity(options); assert.throws(h.check, /Calendar schema identity gate rejected/); privateLogs(h.logs);
  }
});
test('log whitelist rejects arbitrary reason/value/fingerprint fields', () => {
  const logs = [];
  assert.throws(() => requireWorkerDatabaseIdentity({ checked: false, failureCondition: connection, diagnostic: { host: connection, workerBindingsHttpStatus: connection }, migrationIdentityFingerprint: 'canary' }, (...a) => logs.push(a)), /IDENTITY_UNCHECKED/);
  privateLogs(logs);
});
