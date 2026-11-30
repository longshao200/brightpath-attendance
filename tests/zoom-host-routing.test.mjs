import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ZoomTokenCache } from '../lib/zoom-token-cache.mjs';
import { isZoomProviderAccountKey } from '../lib/zoom-provider-accounts.mjs';
import { compile } from './support/route-runtime.mjs';
import { strip } from './support/cross-account-runtime.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const apiSource = strip(await read('lib/zoom-api.ts'));
const productionEmail = {
  1: 'onlinezoomtuition@gmail.com',
  2: 'onlinezoomtuition02@gmail.com',
  3: 'onlinezoomtuition03@gmail.com',
  4: 'onlinezoomtuition02@gmail.com',
};
const input = { topic: 'Fixture', startTime: '2030-01-01T08:00:00', duration: 45 };
const owner = { id: 'owner-first', email: productionEmail[1], type: 2 };
const expectedUser = slot => ({ id: `host-${slot}`, email: productionEmail[slot], type: 2 });

function fixture({ pages = {}, overrides = {} } = {}) {
  const env = { ZOOM_ACCOUNT_ID: 'context-1', ZOOM_CLIENT_ID: 'client-1', ZOOM_CLIENT_SECRET: 'secret-1' };
  for (const slot of [2, 3, 4]) {
    Object.assign(env, {
      [`ZOOM_ACCOUNT_${slot}_ACCOUNT_ID`]: `context-${slot}`,
      [`ZOOM_ACCOUNT_${slot}_CLIENT_ID`]: `client-${slot}`,
      [`ZOOM_ACCOUNT_${slot}_CLIENT_SECRET`]: `secret-${slot}`,
    });
  }
  for (const slot of [1, 3, 4]) env[`ZOOM_ACCOUNT_${slot}_HOST_EMAIL`] = productionEmail[slot];
  Object.assign(env, overrides);
  const requests = [];
  const fetch = async (url, init) => {
    const target = new URL(url);
    const auth = new Headers(init.headers).get('authorization');
    if (target.pathname === '/oauth/token') {
      const body = new URLSearchParams(init.body);
      const slot = Number(body.get('account_id')?.split('-')[1]);
      assert.equal(body.get('grant_type'), 'account_credentials');
      assert.equal(auth, `Basic ${btoa(`client-${slot}:secret-${slot}`)}`);
      requests.push([slot, 'OAUTH']);
      return Response.json({ access_token: `token-${slot}` });
    }
    const slot = Number(auth?.match(/^Bearer token-([1234])$/)?.[1]);
    assert.ok(slot);
    const method = init.method ?? 'GET';
    requests.push([slot, method, target.pathname, target.searchParams.get('next_page_token')]);
    if (target.pathname === '/v2/users') {
      assert.equal(target.searchParams.get('status'), 'active');
      const page = target.searchParams.get('next_page_token');
      return Response.json(pages[slot]?.[page ?? 'first'] ?? {
        users: [slot === 1 ? { ...owner, email: 'another-owner@example.test' } : owner, expectedUser(slot)],
      });
    }
    assert.equal(method, 'POST');
    return Response.json({ id: 123, host_id: target.pathname.split('/')[3] }, { status: 201 });
  };
  const api = compile(apiSource, { env, fetch, ZoomTokenCache, isZoomProviderAccountKey },
    'return {getZoomAccessToken,resolveZoomMeetingHost,createZoomMeeting,ZoomHostConfigurationError};');
  return { api, requests };
}

test('each provider uses its OAuth credentials, matches its Gmail after the owner, and POSTs to the matching host', async () => {
  const { api, requests } = fixture();
  // Same Gmail, different tenant-issued IDs. Resolve both again to catch an email-only cache.
  for (const slot of [4, 2, 1, 3, 2, 4]) {
    const provider = `ZOOM_ACCOUNT_${slot}`;
    const token = await api.getZoomAccessToken(provider);
    const { host } = await api.resolveZoomMeetingHost(provider, token);
    assert.equal(host.email, productionEmail[slot]);
    assert.equal(host.id, `host-${slot}`);
    assert.equal((await api.createZoomMeeting(provider, token, host.id, input)).data.host_id, host.id);
  }
  assert.deepEqual(requests.filter(([, method]) => method === 'OAUTH').map(([slot]) => slot), [4, 2, 1, 3]);
  assert.deepEqual(requests.filter(([, method]) => method === 'POST').map(([slot, , path]) => [slot, path]),
    [4, 2, 1, 3, 2, 4].map(slot => [slot, `/v2/users/host-${slot}/meetings`]));
  assert.equal(requests.filter(([, method]) => method === 'GET').length, 6);
});

test('legacy Account 2 can use its Basic host and ignores Account 4 configuration', async () => {
  const { api, requests } = fixture({
    overrides: { ZOOM_ACCOUNT_4_HOST_EMAIL: '' },
    pages: { 2: { first: { users: [owner, { ...expectedUser(2), type: 1 }] } } },
  });
  const token = await api.getZoomAccessToken('ZOOM_ACCOUNT_2');
  const { host } = await api.resolveZoomMeetingHost('ZOOM_ACCOUNT_2', token);
  assert.equal(host.id, 'host-2');
  assert.equal(host.type, 1);
  assert.equal((await api.resolveZoomMeetingHost('ZOOM_ACCOUNT_2', token, { savedHostId: 'host-2', requireSavedHost: true })).host.id, host.id);
  await assert.rejects(api.resolveZoomMeetingHost('ZOOM_ACCOUNT_2', token, { savedHostId: 'host-4' }), /not found/);
  assert.ok(requests.every(([slot]) => slot === 2));
});

test('configured host can appear on a later active user page', async () => {
  const { api, requests } = fixture({ pages: { 4: {
    first: { users: [owner], next_page_token: 'second' },
    second: { users: [expectedUser(4)] },
  } } });
  const { host } = await api.resolveZoomMeetingHost('ZOOM_ACCOUNT_4', await api.getZoomAccessToken('ZOOM_ACCOUNT_4'));
  assert.equal(host.id, 'host-4');
  assert.deepEqual(requests.filter(([, method]) => method === 'GET').map(([, , , cursor]) => cursor), [null, 'second']);
});

for (const [label, users, overrides, reason] of [
  ['empty configuration', [expectedUser(4)], { ZOOM_ACCOUNT_4_HOST_EMAIL: ' ' }, /set ZOOM_ACCOUNT_4_HOST_EMAIL/],
  ['missing host', [owner], {}, /not found/],
  ['inactive host', [owner, { ...expectedUser(4), status: 'inactive' }], {}, /inactive or ineligible/],
  ['unlicensed host', [owner, { ...expectedUser(4), type: 1 }], {}, /inactive or ineligible/],
  ['duplicate email', [owner, expectedUser(4), { ...expectedUser(4), id: 'duplicate', email: productionEmail[4].toUpperCase() }], {}, /multiple users/],
]) {
  test(`a ${label} blocks the Zoom POST without an owner fallback`, async () => {
    const { api, requests } = fixture({ pages: { 4: { first: { users } } }, overrides });
    await assert.rejects(async () => {
      const token = await api.getZoomAccessToken('ZOOM_ACCOUNT_4');
      const { host } = await api.resolveZoomMeetingHost('ZOOM_ACCOUNT_4', token);
      await api.createZoomMeeting('ZOOM_ACCOUNT_4', token, host.id, input);
    }, error => error instanceof api.ZoomHostConfigurationError && reason.test(error.message));
    assert.ok(requests.every(([, method]) => method !== 'POST'));
  });
}
