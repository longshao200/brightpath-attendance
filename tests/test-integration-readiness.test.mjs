import assert from 'node:assert/strict';
import test from 'node:test';
import { TEST_RESOURCES as resources, TEST_SECRET_NAMES, validateTestIntegrationConfiguration,
  assertTestDatabaseIdentity, testBackupBucket, assertTestRestore, runTestJob } from '../lib/test-resource-boundaries.mjs';
import { testProviderPlan } from '../lib/test-provider-plans.mjs';

// Entirely synthetic identities, not approved accounts or addresses.
const reviewed = () => ({ environment: 'test', project: resources.project, bucket: resources.bucket,
  origin: 'https://test.example.invalid', teacherOrigin: 'https://teacher.example.invalid', productionOrigin: 'https://prod.example.invalid',
  zoomAccount: 'synthetic-test-account', zoomHost: 'synthetic-test-host', zoomClient: 'synthetic-test-client',
  googleClient: 'synthetic-test-google-client', googleSubject: 'synthetic-test-sub', googleCalendar: 'synthetic-test@group.calendar.google.com',
  sender: 'test@example.invalid', recipients: ['approved@example.invalid'], automaticCron: false,
  protectedIdentities: Object.fromEntries(['zoomAccount','zoomHost','zoomClient','googleClient','googleSubject','googleCalendar','sender']
    .map(field => [field, ['synthetic-protected-teacher', 'synthetic-protected-production']])) });
const runtime = () => ({ ENVIRONMENT: 'test', ...Object.fromEntries(TEST_SECRET_NAMES.map(name => [name, 'synthetic-secret'])),
  TEST_ZOOM_ACCOUNT_ID: reviewed().zoomAccount, TEST_ZOOM_HOST_ID: reviewed().zoomHost, TEST_ZOOM_CLIENT_ID: reviewed().zoomClient,
  TEST_GOOGLE_CLIENT_ID: reviewed().googleClient, TEST_GOOGLE_ACCOUNT_SUB: reviewed().googleSubject,
  TEST_GOOGLE_CALENDAR_ID: reviewed().googleCalendar, TEST_GOOGLE_REDIRECT_URI: `${reviewed().origin}/api/google-calendar/callback` });
const key = 'test/2026-10-26/11111111-1111-1111-1111-111111111111.json';
const mapping = provider => provider === 'zoom'
  ? { environment: 'test', project: resources.project, account: reviewed().zoomAccount, host: reviewed().zoomHost, id: '123456789' }
  : { environment: 'test', project: resources.project, subject: reviewed().googleSubject, calendar: reviewed().googleCalendar, id: 'abc123' };
const observed = provider => ({ ...mapping(provider), testProject: resources.project });
const plan = operation => testProviderPlan(runtime(), reviewed(), { start: '2026-11-01T00:00:00Z', ...operation });

test('explicit synthetic Test configuration is accepted without logging secret values', () => {
  validateTestIntegrationConfiguration(runtime(), reviewed());
});
for (const name of TEST_SECRET_NAMES) test(`missing ${name} fails closed`, () => {
  const env = runtime(); delete env[name];
  assert.throws(() => validateTestIntegrationConfiguration(env, reviewed()), /^Error: TEST_CREDENTIAL_MISSING_OR_UNSAFE$/);
});
for (const name of ['ZOOM_ACCOUNT_ID','GOOGLE_CLIENT_SECRET','RESEND_API_KEY','DATABASE_URL','STAGING_DATABASE_URL','PRODUCTION_TOKEN','WEBHOOK_URL','APP_BASE_URL','NOTIFICATION_FROM_EMAIL']) {
  test(`generic/live ${name} cannot be inherited`, () => {
    assert.throws(() => validateTestIntegrationConfiguration({ ...runtime(), [name]: 'must-not-appear-in-errors' }, reviewed()), /^Error: TEST_LIVE_CONFIGURATION_REJECTED$/);
  });
}
for (const change of [ { ENVIRONMENT: 'staging' }, { TEST_ZOOM_ACCOUNT_ID: 'teacher' },
  { TEST_GOOGLE_ACCOUNT_SUB: 'teacher' }, { TEST_GOOGLE_CALENDAR_ID: 'primary' },
  { TEST_GOOGLE_REDIRECT_URI: 'https://teacher.example.invalid/api/google-calendar/callback' },
  { TEST_GOOGLE_REDIRECT_URI: 'https://test.example.invalid.evil/api/google-calendar/callback' },
  { TEST_RESEND_API_KEY: 'secret\nunsafe' } ]) test(`unsafe runtime rejected: ${Object.keys(change)[0]}`, () => {
    assert.throws(() => validateTestIntegrationConfiguration({ ...runtime(), ...change }, reviewed()), /TEST_/);
  });
for (const change of [{ project: 'teacher' }, { bucket: 'brightpath-system-backups-staging' },
  { origin: reviewed().teacherOrigin }, { origin: 'http://test.example.invalid' }, { origin: 'https://test.example.invalid/path' },
  { automaticCron: true }, { recipients: [] }, { recipients: ['a@example.invalid,b@example.invalid'] },
  { protectedIdentities: {} }, { zoomHost: 'synthetic-protected-teacher' }]) {
  test(`unsafe reviewed manifest rejected: ${Object.keys(change)[0]}`, () => {
    assert.throws(() => validateTestIntegrationConfiguration(runtime(), { ...reviewed(), ...change }), /TEST_/);
  });
}

test('R2 wrapper rejects foreign bucket and paths before touching storage', async () => {
  let calls = 0; const bucket = { async get() { calls++; }, async put() { calls++; } };
  for (const name of [undefined, 'brightpath-system-backups-staging', 'brightpath-system-backups-production'])
    assert.throws(() => testBackupBucket(bucket, name), /BUCKET_REJECTED/);
  const guarded = testBackupBucket(bucket, resources.bucket);
  for (const path of [key.replace('test/', 'staging/'), key.replace('test/', 'production/'), `test/../${key}`, `/test/${key}`, key + '?other', key + '\n', key.replace('test/', 'test%2f')]) {
    await assert.rejects(guarded.get(path), /KEY_REJECTED/);
    await assert.rejects(guarded.put(path, 'no write'), /KEY_REJECTED/);
  }
  assert.equal(calls, 0);
  await guarded.get(key); await guarded.put(key, 'synthetic'); assert.equal(calls, 2);
});
test('restore rejects foreign metadata, payloads and destinations', () => {
  const point = { source_environment: 'test', storage_key: key };
  assertTestRestore(point, 'test', { sourceEnvironment: 'test', storageKey: key }, { sourceEnvironment: 'test' });
  for (const destination of ['staging','production','unknown']) assert.throws(() => assertTestRestore(point, destination), /ENVIRONMENT_REJECTED/);
  assert.throws(() => assertTestRestore({ ...point, source_environment: 'staging' }, 'test'), /ENVIRONMENT_REJECTED/);
  assert.throws(() => assertTestRestore(point, 'test', { sourceEnvironment: 'test', storageKey: key }, { sourceEnvironment: 'staging' }), /PAYLOAD_REJECTED/);
});

for (const provider of ['zoom','google']) {
  for (const action of ['create','update','cancel', ...(provider === 'zoom' ? ['import'] : [])]) {
    test(`${provider} ${action} plans only the pinned vendor and Test identity`, () => {
      const result = plan({ provider, action, mapping: mapping(provider), observed: observed(provider) });
      assert.equal(new URL(result.url).hostname, provider === 'zoom' ? 'api.zoom.us' : 'www.googleapis.com');
      assert.equal(result.method, { create: 'POST', update: 'PATCH', cancel: 'DELETE', import: 'GET' }[action]);
      if (provider === 'google' && result.body) { assert.equal(result.body.attendees, undefined); assert.match(result.url, /sendUpdates=none$/); }
    });
  }
  for (const action of ['update','cancel', ...(provider === 'zoom' ? ['import'] : [])]) {
    test(`${provider} ${action} rejects non-Test mappings and stale observations`, () => {
      for (const changed of [{ environment: 'staging' }, { project: 'other' }, { id: '../../teacher' },
        provider === 'zoom' ? { account: 'teacher' } : { calendar: 'primary' }]) {
        assert.throws(() => plan({ provider, action, mapping: { ...mapping(provider), ...changed }, observed: observed(provider) }), /TEST_/);
      }
      assert.throws(() => plan({ provider, action, mapping: mapping(provider), observed: { ...observed(provider), id: 'different' } }), /TEST_/);
      assert.throws(() => plan({ provider, action, mapping: mapping(provider) }), /TEST_/);
    });
  }
}
test('OAuth plan pins callback/client/scopes and requires actor-bound state', () => {
  const result = plan({ provider: 'google', action: 'oauth', state: '11111111-1111-1111-1111-111111111111'.repeat(2) });
  const url = new URL(result.url);
  assert.equal(url.searchParams.get('redirect_uri'), runtime().TEST_GOOGLE_REDIRECT_URI);
  assert.equal(url.searchParams.get('client_id'), reviewed().googleClient);
  assert.throws(() => plan({ provider: 'google', action: 'oauth' }), /STATE_REQUIRED/);
});
test('email allows exactly one approved recipient; never accepts bulk recipients', () => {
  const result = plan({ provider: 'email', action: 'send', to: 'approved@example.invalid' });
  assert.deepEqual(result.body.to, ['approved@example.invalid']);
  for (const to of ['student@example.invalid','teacher@example.invalid','parent@example.invalid','approved@example.invalid,other@example.invalid', ['approved@example.invalid']])
    assert.throws(() => plan({ provider: 'email', action: 'send', to }), /RECIPIENT_REJECTED/);
});
test('no unknown provider action or arbitrary endpoint can be planned', () => {
  assert.throws(() => plan({ provider: 'zoom', action: 'bulk-delete' }), /OPERATION_REJECTED/);
  assert.throws(() => plan({ provider: 'webhook', action: 'create' }), /PROVIDER_REJECTED/);
});
test('runtime DB identity denies owner credentials, wrong project, and elevated memberships', () => {
  const identity = { project: resources.project, host: resources.host, hyperdrive: resources.hyperdrive, database: 'postgres', user: resources.role,
    superuser: false, bypassrls: false, createdb: false, createrole: false, replication: false, owner: false, privilegedMembership: false };
  assertTestDatabaseIdentity(identity);
  for (const change of [{ user: 'postgres' }, { project: 'teacher' }, { host: 'db.teacher.supabase.co' }, { hyperdrive: 'teacher' },
    ...['superuser','bypassrls','createdb','createrole','replication','owner','privilegedMembership'].map(key => ({ [key]: true }))])
    assert.throws(() => assertTestDatabaseIdentity({ ...identity, ...change }), /TEST_RUNTIME_DATABASE_/);
  assert.throws(() => assertTestDatabaseIdentity({ ...identity, bypassrls: undefined }), /PRIVILEGES_REJECTED/);
});
test('manual jobs claim once durably, deny scheduled and Teacher execution, retain uncertain claims', async () => {
  const keys = new Set(); let runs = 0;
  const job = { environment: 'test', trigger: 'manual', actorRole: 'MAIN_ADMIN', key: 'test:synthetic-job-01',
    claim: async key => { if (keys.has(key)) return false; keys.add(key); return true; }, run: async () => { runs++; } };
  for (const change of [{ environment: 'staging' }, { trigger: 'scheduled' }, { actorRole: 'TEACHER' }, { key: 'production:job' }])
    await assert.rejects(runTestJob({ ...job, ...change }), /JOB_REJECTED/);
  assert.equal(keys.size, 0);
  await runTestJob(job); await assert.rejects(runTestJob(job), /ALREADY_CLAIMED/); assert.equal(runs, 1);
  await assert.rejects(runTestJob({ ...job, key: 'test:uncertain-job-02', run: async () => { throw new Error('unknown outcome'); } }), /unknown outcome/);
  await assert.rejects(runTestJob({ ...job, key: 'test:uncertain-job-02' }), /ALREADY_CLAIMED/);
});
