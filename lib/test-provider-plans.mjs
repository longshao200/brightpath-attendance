import { validateTestIntegrationConfiguration, assertTestEmailRecipient, assertTestProviderMapping, TEST_RESOURCES } from './test-resource-boundaries.mjs';

// Pure request plans: no network, token storage, mapping writes or route. Existing
// lifecycle code remains authoritative. A future reviewed adapter must obtain
// fresh observations from the provider, never from an HTTP request body.
export function testProviderPlan(runtime, reviewed, operation) {
  validateTestIntegrationConfiguration(runtime, reviewed);
  const { provider, action } = operation;
  if (provider === 'email') {
    if (action !== 'send') throw new Error('TEST_OPERATION_REJECTED');
    assertTestEmailRecipient(reviewed, operation.to);
    return { method: 'POST', url: 'https://api.resend.com/emails',
      body: { from: reviewed.sender, to: [operation.to], subject: '[BrightPath Test] API delivery check',
        text: 'Explicitly requested BrightPath Test integration check.' } };
  }
  if (provider === 'google' && action === 'oauth') {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    // State is generated/consumed by the existing actor/session-bound OAuth
    // flow. No arbitrary redirect, scopes, subject, token or state fallback.
    if (typeof operation.state !== 'string' || !/^[a-f0-9-]{72}$/.test(operation.state)) throw new Error('TEST_OAUTH_STATE_REQUIRED');
    url.search = new URLSearchParams({ client_id: runtime.TEST_GOOGLE_CLIENT_ID,
      redirect_uri: runtime.TEST_GOOGLE_REDIRECT_URI, response_type: 'code',
      scope: 'openid email https://www.googleapis.com/auth/calendar.events',
      state: operation.state, access_type: 'offline' }).toString();
    return { method: 'GET', url: url.href };
  }
  if (!['create', 'update', 'cancel', 'import'].includes(action)) throw new Error('TEST_OPERATION_REJECTED');
  if (provider === 'google' && action === 'import') throw new Error('TEST_OPERATION_REJECTED');
  if (action !== 'create') assertTestProviderMapping(reviewed, provider, operation.mapping, operation.observed);
  const method = action === 'create' ? 'POST' : action === 'cancel' ? 'DELETE' : action === 'import' ? 'GET' : 'PATCH';
  if (provider === 'zoom') {
    const url = action === 'create'
      ? `https://api.zoom.us/v2/users/${encodeURIComponent(reviewed.zoomHost)}/meetings`
      : `https://api.zoom.us/v2/meetings/${encodeURIComponent(operation.mapping.id)}`;
    // This is a controlled one-off smoke test, not a new class lifecycle.
    // The Test adapter must verify host/account and save returned IDs before
    // subsequent operations. Unknown create outcomes must never auto-retry.
    return { method, url, ...(['POST', 'PATCH'].includes(method) ? { body: {
      topic: '[BrightPath Test] integration check', agenda: `brightpath-test:${TEST_RESOURCES.project}`,
      type: 2, start_time: smokeTime(operation.start), duration: 15, timezone: 'Asia/Kuala_Lumpur',
    } } : {}) };
  }
  if (provider === 'google') {
    const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(reviewed.googleCalendar)}/events`;
    return { method, url: `${base}${action === 'create' ? '' : `/${encodeURIComponent(operation.mapping.id)}`}?sendUpdates=none`,
      ...(['POST', 'PATCH'].includes(method) ? { body: { summary: '[BrightPath Test] integration check',
        start: { dateTime: smokeTime(operation.start) },
        end: { dateTime: new Date(Date.parse(smokeTime(operation.start)) + 900000).toISOString() },
        extendedProperties: { private: { brightpathTestProject: TEST_RESOURCES.project } },
      } } : {}) };
  }
  throw new Error('TEST_PROVIDER_REJECTED');
}

function smokeTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
    || !Number.isFinite(Date.parse(value))) throw new Error('TEST_TIME_REJECTED');
  return value;
}
