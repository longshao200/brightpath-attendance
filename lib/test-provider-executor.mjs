import { TEST_RESOURCES, validateTestIntegrationConfiguration, assertTestProviderMapping, assertTestEmailRecipient } from './test-resource-boundaries.mjs';
import { testProviderPlan } from './test-provider-plans.mjs';

const deny = code => { throw new Error(code); };
const jsonBody = init => {
  try { return JSON.parse(init.body); } catch { deny('TEST_PROVIDER_BODY_REJECTED'); }
};
const bearer = init => {
  const value = new Headers(init?.headers).get('authorization');
  if (!value?.startsWith('Bearer ') || /[\r\n]/.test(value)) deny('TEST_PROVIDER_TOKEN_REQUIRED');
  return value.slice(7);
};

// Dependency injection is used by synthetic HTTP tests. Production call sites
// obtain the policy from the server-only reviewed source module, never a body,
// query parameter, header, environment approval flag, or browser-supplied claim.
export function createTestProviderExecutor(runtime, policy, transport = globalThis.fetch) {
  validateTestIntegrationConfiguration(runtime, policy);
  const request = async (url, init = {}) => {
    try {
      const response = await transport(url, { ...init, redirect: 'error',
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
      if (response.status >= 300 && response.status < 400) deny('TEST_PROVIDER_REDIRECT_REJECTED');
      return response;
    } catch { deny('TEST_PROVIDER_TRANSPORT_UNCONFIRMED'); }
  };
  const read = async (url, token) => {
    const response = await request(url, { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) deny('TEST_PROVIDER_IDENTITY_UNVERIFIED');
    try { return await response.json(); } catch { deny('TEST_PROVIDER_IDENTITY_UNVERIFIED'); }
  };
  const zoomHost = async token => {
    const host = await read(`https://api.zoom.us/v2/users/${encodeURIComponent(policy.zoomHost)}`, token);
    if (host.id !== policy.zoomHost || host.account_id !== policy.zoomAccount) deny('TEST_ZOOM_ACCOUNT_REJECTED');
  };
  const googleIdentity = async token => {
    // Tokeninfo is never logged, returned, or included in errors. Aud and expiry
    // are checked in addition to the authenticated userinfo subject.
    const infoResponse = await request(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`);
    if (!infoResponse.ok) deny('TEST_GOOGLE_TOKEN_REJECTED');
    let info;
    try { info = await infoResponse.json(); } catch { deny('TEST_GOOGLE_TOKEN_REJECTED'); }
    if (info.aud !== policy.googleClient || !Number.isFinite(Number(info.expires_in)) || Number(info.expires_in) <= 0
      || !String(info.scope).split(' ').includes('https://www.googleapis.com/auth/calendar.events')) deny('TEST_GOOGLE_TOKEN_REJECTED');
    const identity = await read('https://openidconnect.googleapis.com/v1/userinfo', token);
    if (identity.sub !== policy.googleSubject) deny('TEST_GOOGLE_SUBJECT_REJECTED');
    return identity;
  };

  async function zoom(url, init = {}) {
    const target = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    if (target.origin !== 'https://api.zoom.us' || target.hash || target.username || target.password) deny('TEST_ZOOM_ENDPOINT_REJECTED');
    const token = bearer(init);
    await zoomHost(token);
    const meeting = /^\/v2\/meetings\/(\d+)$/.exec(target.pathname);
    const hostMeetings = target.pathname === `/v2/users/${encodeURIComponent(policy.zoomHost)}/meetings`;
    if (target.pathname === '/v2/users' && method === 'GET' && [...target.searchParams.keys()].every(k => ['status','page_size'].includes(k))) {
      const host = await read(`https://api.zoom.us/v2/users/${encodeURIComponent(policy.zoomHost)}`, token);
      return Response.json({ users: [host] });
    }
    if (meeting) {
      if (!['GET','PATCH','DELETE'].includes(method)
        || [...target.searchParams.keys()].some(k => k !== 'occurrence_id')
        || target.searchParams.getAll('occurrence_id').length > 1) deny('TEST_ZOOM_ENDPOINT_REJECTED');
      const observedResponse = await request(`${target.origin}${target.pathname}`, { headers: { authorization: `Bearer ${token}` } });
      // GET/DELETE missing resources are already absent; preserve existing
      // lifecycle's authoritative error handling without another mutation.
      if ([404,410].includes(observedResponse.status)) return observedResponse;
      if (!observedResponse.ok) deny('TEST_ZOOM_RESOURCE_UNVERIFIED');
      const observed = await observedResponse.clone().json().catch(() => null);
      assertTestProviderMapping(policy, 'zoom', { environment: 'test', project: TEST_RESOURCES.project,
        account: policy.zoomAccount, host: policy.zoomHost, id: meeting[1] },
      { account: policy.zoomAccount, host: observed?.host_id, id: String(observed?.id) });
      if (method === 'GET') return observedResponse;
      const occurrence = target.searchParams.get('occurrence_id');
      if (occurrence && !(observed.occurrences ?? []).some(item => item.occurrence_id === occurrence)) deny('TEST_ZOOM_OCCURRENCE_REJECTED');
      if (method === 'PATCH') {
        const body = jsonBody(init);
        if (body.host_id || body.schedule_for || body.alternative_hosts || body.settings?.alternative_hosts) deny('TEST_ZOOM_HOST_CHANGE_REJECTED');
      }
    } else if (!hostMeetings || !['GET','POST'].includes(method)
      || (method === 'POST' && target.search)) deny('TEST_ZOOM_ENDPOINT_REJECTED');
    if (hostMeetings && method === 'GET' && [...target.searchParams.keys()].some(k => !['type','page_size','next_page_token'].includes(k))) deny('TEST_ZOOM_ENDPOINT_REJECTED');
    if (hostMeetings && method === 'POST') {
      const body = jsonBody(init);
      if (body.schedule_for || body.host_id || body.settings?.alternative_hosts) deny('TEST_ZOOM_HOST_CHANGE_REJECTED');
    }
    const response = await request(target.href, init);
    if (hostMeetings && method === 'POST' && response.ok) {
      const created = await response.clone().json().catch(() => null);
      if (created?.host_id !== policy.zoomHost || !/^\d+$/.test(String(created?.id))) deny('TEST_ZOOM_CREATE_UNCONFIRMED');
    }
    return response;
  }

  async function google(url, init = {}) {
    const target = new URL(url);
    if (target.username || target.password || target.hash) deny('TEST_GOOGLE_ENDPOINT_REJECTED');
    if (target.href === 'https://oauth2.googleapis.com/token') {
      if (init.method !== 'POST') deny('TEST_GOOGLE_ENDPOINT_REJECTED');
      const form = new URLSearchParams(init.body);
      if (form.get('client_id') !== runtime.TEST_GOOGLE_CLIENT_ID || form.get('client_secret') !== runtime.TEST_GOOGLE_CLIENT_SECRET
        || !['authorization_code','refresh_token'].includes(form.get('grant_type'))
        || (form.get('grant_type') === 'authorization_code' && form.get('redirect_uri') !== runtime.TEST_GOOGLE_REDIRECT_URI)) deny('TEST_GOOGLE_OAUTH_REJECTED');
      const response = await request(target.href, init);
      if (response.ok) {
        const tokens = await response.clone().json().catch(() => null);
        if (!tokens?.access_token || typeof tokens.expires_in !== 'number' || tokens.expires_in <= 0) deny('TEST_GOOGLE_TOKEN_REJECTED');
        await googleIdentity(tokens.access_token);
      }
      return response;
    }
    const token = bearer(init);
    const identity = await googleIdentity(token);
    if (target.href === 'https://openidconnect.googleapis.com/v1/userinfo' && (init.method ?? 'GET') === 'GET') return Response.json(identity);
    const base = `/calendar/v3/calendars/${encodeURIComponent(policy.googleCalendar)}`;
    const method = (init.method ?? 'GET').toUpperCase();
    if (target.origin !== 'https://www.googleapis.com' || !target.pathname.startsWith(base)
      || [...target.searchParams.keys()].some(k => k !== 'sendUpdates')
      || (target.searchParams.has('sendUpdates') && target.searchParams.get('sendUpdates') !== 'none')) deny('TEST_GOOGLE_ENDPOINT_REJECTED');
    if (target.pathname === base && method === 'GET') return request(target.href, init);
    const event = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/events/([a-v0-9]+)$`).exec(target.pathname);
    if (target.pathname === `${base}/events` && method === 'POST') {
      const body = jsonBody(init);
      for (const attendee of body.attendees ?? []) assertTestEmailRecipient(policy, attendee.email);
      body.extendedProperties = { ...body.extendedProperties, private: { ...body.extendedProperties?.private, brightpathTestProject: TEST_RESOURCES.project } };
      target.searchParams.set('sendUpdates', 'none');
      return request(target.href, { ...init, body: JSON.stringify(body) });
    }
    if (!event || !['GET','PATCH','DELETE'].includes(method)) deny('TEST_GOOGLE_ENDPOINT_REJECTED');
    const existing = await request(`${target.origin}${target.pathname}`, { headers: { authorization: `Bearer ${token}` } });
    if ([404,410].includes(existing.status)) return existing;
    if (!existing.ok) deny('TEST_GOOGLE_RESOURCE_UNVERIFIED');
    const observed = await existing.clone().json().catch(() => null);
    assertTestProviderMapping(policy, 'google', { environment: 'test', project: TEST_RESOURCES.project,
      subject: policy.googleSubject, calendar: policy.googleCalendar, id: event[1] },
    { subject: identity.sub, calendar: policy.googleCalendar, id: observed?.id,
      testProject: observed?.extendedProperties?.private?.brightpathTestProject });
    for (const attendee of observed.attendees ?? []) assertTestEmailRecipient(policy, attendee.email);
    if (method === 'GET') return existing;
    if (method === 'PATCH') {
      const body = jsonBody(init);
      for (const attendee of body.attendees ?? []) assertTestEmailRecipient(policy, attendee.email);
      body.extendedProperties = { ...body.extendedProperties, private: { ...body.extendedProperties?.private, brightpathTestProject: TEST_RESOURCES.project } };
      init = { ...init, body: JSON.stringify(body) };
    }
    target.searchParams.set('sendUpdates', 'none');
    return request(target.href, init);
  }

  async function email(url, init = {}) {
    if (url !== 'https://api.resend.com/emails' || init.method !== 'POST' || bearer(init) !== runtime.TEST_RESEND_API_KEY) deny('TEST_EMAIL_ENDPOINT_REJECTED');
    const body = jsonBody(init);
    const to = Array.isArray(body.to) && body.to.length === 1 ? body.to[0] : null;
    // Reuse PR300's complete single-recipient request-plan validation.
    testProviderPlan(runtime, policy, { provider: 'email', action: 'send', to });
    if (body.from !== policy.sender || body.cc || body.bcc || body.scheduled_at || body.headers || body.attachments) deny('TEST_EMAIL_PAYLOAD_REJECTED');
    const headers = new Headers(init.headers);
    if (!headers.get('Idempotency-Key')) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
      headers.set('Idempotency-Key', `brightpath-test/${Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')}`);
    }
    return request(url, { ...init, headers });
  }

  async function zoomToken(url, init) {
    const body = new URLSearchParams(init?.body);
    if (url !== 'https://zoom.us/oauth/token' || init?.method !== 'POST'
      || body.get('grant_type') !== 'account_credentials' || body.get('account_id') !== policy.zoomAccount
      || new Headers(init.headers).get('authorization') !== `Basic ${btoa(`${runtime.TEST_ZOOM_CLIENT_ID}:${runtime.TEST_ZOOM_CLIENT_SECRET}`)}`) deny('TEST_ZOOM_OAUTH_REJECTED');
    const response = await request(url, init);
    if (response.ok) {
      const result = await response.clone().json().catch(() => null);
      if (!result?.access_token || typeof result.expires_in !== 'number' || result.expires_in <= 0) deny('TEST_ZOOM_TOKEN_REJECTED');
      await zoomHost(result.access_token);
    }
    return response;
  }
  return Object.freeze({ zoom, zoomToken, google, email });
}
