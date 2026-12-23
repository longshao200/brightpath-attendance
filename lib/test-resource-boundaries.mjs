// These contracts prepare future Test integration. They do not unlock the Worker.
export const TEST_RESOURCES = Object.freeze({
  project: 'gglcsbjuctkumorhlqsw',
  bootstrapPlanSha256: '5d00ac02bbaffd4f4dde99fde23d8d12a5ea22b459f2cba2d1e822d9c2208261',
  runtimePolicyCount: 131,
  host: 'db.gglcsbjuctkumorhlqsw.supabase.co',
  hyperdrive: '355b4c451fc6461084d681e1bbaec672',
  bucket: 'brightpath-system-backups-test',
  role: 'brightpath_test_runtime',
});

const requireSafe = (condition, code) => { if (!condition) throw new Error(code); };

export function assertTestDatabaseIdentity(identity) {
  requireSafe(identity?.project === TEST_RESOURCES.project && identity.host === TEST_RESOURCES.host
    && identity.hyperdrive === TEST_RESOURCES.hyperdrive && identity.database === 'postgres'
    && identity.user === TEST_RESOURCES.role, 'TEST_RUNTIME_DATABASE_IDENTITY_REJECTED');
  requireSafe(['superuser', 'bypassrls', 'createdb', 'createrole', 'replication', 'owner', 'privilegedMembership']
    .every(key => identity[key] === false), 'TEST_RUNTIME_DATABASE_PRIVILEGES_REJECTED');
}

export function assertTestBackupKey(key) {
  requireSafe(typeof key === 'string' && key.trim() === key
    && /^test\/\d{4}-\d{2}-\d{2}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(key), 'TEST_BACKUP_KEY_REJECTED');
}

export function testBackupBucket(bucket, bucketName) {
  requireSafe(bucketName === TEST_RESOURCES.bucket, 'TEST_BACKUP_BUCKET_REJECTED');
  return {
    async put(key, value, options) { assertTestBackupKey(key); return bucket.put(key, value, options); },
    async get(key) { assertTestBackupKey(key); return bucket.get(key); },
  };
}

export function assertTestRestore(point, destination, manifest, payload) {
  requireSafe(destination === 'test' && point?.source_environment === 'test', 'TEST_RESTORE_ENVIRONMENT_REJECTED');
  assertTestBackupKey(point.storage_key);
  if (manifest || payload) requireSafe(manifest?.sourceEnvironment === 'test'
    && payload?.sourceEnvironment === 'test' && manifest.storageKey === point.storage_key,
  'TEST_RESTORE_PAYLOAD_REJECTED');
}

export const TEST_SECRET_NAMES = Object.freeze([
  'TEST_ZOOM_ACCOUNT_ID', 'TEST_ZOOM_HOST_ID', 'TEST_ZOOM_CLIENT_ID', 'TEST_ZOOM_CLIENT_SECRET',
  'TEST_GOOGLE_CLIENT_ID', 'TEST_GOOGLE_CLIENT_SECRET', 'TEST_GOOGLE_ACCOUNT_SUB',
  'TEST_GOOGLE_CALENDAR_ID', 'TEST_RESEND_API_KEY',
]);

// A reviewed manifest must be supplied in source by a future separately reviewed
// change. No runtime flag, endpoint override or generic credential fallback.
export function validateTestIntegrationConfiguration(runtime, reviewed) {
  requireSafe(runtime?.ENVIRONMENT === 'test' && reviewed?.environment === 'test', 'TEST_ENVIRONMENT_REQUIRED');
  requireSafe(reviewed.project === TEST_RESOURCES.project && reviewed.bucket === TEST_RESOURCES.bucket,
    'TEST_RESOURCE_IDENTITY_REJECTED');
  requireSafe(Object.keys(runtime).every(key => !/^(ZOOM_|GOOGLE_|RESEND_|APP_BASE_URL$|NOTIFICATION_|PASSWORD_RESET_|DATABASE_URL$|STAGING_|PRODUCTION_|WEBHOOK_)/.test(key)),
    'TEST_LIVE_CONFIGURATION_REJECTED');
  for (const name of TEST_SECRET_NAMES) requireSafe(typeof runtime[name] === 'string'
    && runtime[name].length > 0 && runtime[name].trim() === runtime[name]
    && !/[\r\n\0]/.test(runtime[name]), 'TEST_CREDENTIAL_MISSING_OR_UNSAFE');
  for (const [name, field] of Object.entries({ TEST_ZOOM_ACCOUNT_ID: 'zoomAccount', TEST_ZOOM_HOST_ID: 'zoomHost',
    TEST_ZOOM_CLIENT_ID: 'zoomClient', TEST_GOOGLE_CLIENT_ID: 'googleClient',
    TEST_GOOGLE_ACCOUNT_SUB: 'googleSubject', TEST_GOOGLE_CALENDAR_ID: 'googleCalendar' })) {
    requireSafe(runtime[name] === reviewed[field] && Boolean(reviewed[field]), 'TEST_PROVIDER_IDENTITY_REJECTED');
  }
  let origin;
  try { origin = new URL(reviewed.origin); } catch { throw new Error('TEST_ORIGIN_REJECTED'); }
  requireSafe(origin.protocol === 'https:' && origin.origin === reviewed.origin
    && !origin.username && !origin.password && reviewed.origin !== reviewed.teacherOrigin
    && reviewed.origin !== reviewed.productionOrigin && Boolean(reviewed.teacherOrigin)
    && Boolean(reviewed.productionOrigin), 'TEST_ORIGIN_REJECTED');
  requireSafe(runtime.TEST_GOOGLE_REDIRECT_URI === `${reviewed.origin}/api/google-calendar/callback`, 'TEST_CALLBACK_REJECTED');
  requireSafe(Array.isArray(reviewed.recipients) && reviewed.recipients.length > 0
    && reviewed.recipients.length <= 10 && reviewed.recipients.every(email =>
      typeof email === 'string' && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)), 'TEST_EMAIL_ALLOWLIST_REJECTED');
  requireSafe(typeof reviewed.sender === 'string' && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(reviewed.sender), 'TEST_SENDER_REJECTED');
  requireSafe(reviewed.googleCalendar !== 'primary' && reviewed.automaticCron === false, 'TEST_AUTOMATION_REJECTED');
  // Non-secret identity comparisons need operator evidence; string prefixes do
  // not prove a vendor account is isolated. Never inspect/log secret values.
  for (const field of ['zoomAccount', 'zoomHost', 'zoomClient', 'googleClient', 'googleSubject', 'googleCalendar', 'sender']) {
    requireSafe(Array.isArray(reviewed.protectedIdentities?.[field])
      && reviewed.protectedIdentities[field].length > 0
      && !reviewed.protectedIdentities[field].includes(reviewed[field]), 'TEST_PROTECTED_IDENTITY_REJECTED');
  }
}

export function assertTestEmailRecipient(reviewed, to) {
  requireSafe(typeof to === 'string' && reviewed.recipients.includes(to), 'TEST_EMAIL_RECIPIENT_REJECTED');
}

export function assertTestProviderMapping(reviewed, provider, mapping, observed) {
  requireSafe(mapping?.environment === 'test' && mapping.project === TEST_RESOURCES.project,
    'TEST_PROVIDER_MAPPING_REJECTED');
  if (provider === 'zoom') {
    requireSafe(mapping.account === reviewed.zoomAccount && mapping.host === reviewed.zoomHost
      && observed?.account === mapping.account && observed.host === mapping.host
      && observed.id === mapping.id && /^\d+$/.test(String(mapping.id)), 'TEST_ZOOM_RESOURCE_REJECTED');
  } else if (provider === 'google') {
    requireSafe(mapping.subject === reviewed.googleSubject && mapping.calendar === reviewed.googleCalendar
      && observed?.subject === mapping.subject && observed.calendar === mapping.calendar
      && observed.id === mapping.id && /^[a-v0-9]+$/.test(mapping.id)
      && observed.testProject === TEST_RESOURCES.project, 'TEST_GOOGLE_RESOURCE_REJECTED');
  } else throw new Error('TEST_PROVIDER_REJECTED');
}

// Single explicit job, no loops, retries, timers, cron or provider I/O. The
// caller must atomically claim a durable key before work; uncertain work remains
// claimed. In-memory flags would allow repeats across Worker isolates.
export async function runTestJob({ environment, trigger, actorRole, key, claim, run }) {
  requireSafe(environment === 'test' && trigger === 'manual' && actorRole === 'MAIN_ADMIN'
    && typeof key === 'string' && /^test:[a-z0-9-]{8,80}$/.test(key), 'TEST_JOB_REJECTED');
  requireSafe(await claim(key) === true, 'TEST_JOB_ALREADY_CLAIMED');
  return run();
}
