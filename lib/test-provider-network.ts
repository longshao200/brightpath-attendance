import { type ZoomProviderAccountKey } from "@/lib/zoom-provider-accounts.mjs";
import { env } from 'cloudflare:workers';
import { reviewedTestProviderPolicy } from '@/lib/test-provider-policy.mjs';
import { validateTestIntegrationConfiguration } from '@/lib/test-resource-boundaries.mjs';
import { createTestProviderExecutor } from '@/lib/test-provider-executor.mjs';

export function testProviderConfiguration(runtime: Record<string, unknown> = env, accountKey: ZoomProviderAccountKey = 'ZOOM_ACCOUNT_1') {
  if (accountKey !== 'ZOOM_ACCOUNT_1' && accountKey !== 'ZOOM_ACCOUNT_2') throw new Error('TEST_ZOOM_ACCOUNT_NOT_CONFIGURED');
  validateTestIntegrationConfiguration(runtime, reviewedTestProviderPolicy);
  // Validation above rejects null; no identity can be supplied by a caller.
  if (!reviewedTestProviderPolicy) throw new Error('TEST_PROVIDER_POLICY_MISSING');
  if (accountKey === 'ZOOM_ACCOUNT_2') {
    const second = reviewedTestProviderPolicy.secondZoomAccount;
    if (!second) throw new Error('TEST_ZOOM_SECOND_ACCOUNT_NOT_CONFIGURED');
    const selected: Record<string,unknown> = {...runtime,TEST_ZOOM_ACCOUNT_ID:runtime.TEST_ZOOM_ACCOUNT_2_ACCOUNT_ID,TEST_ZOOM_HOST_ID:runtime.TEST_ZOOM_ACCOUNT_2_HOST_ID,
      TEST_ZOOM_CLIENT_ID:runtime.TEST_ZOOM_ACCOUNT_2_CLIENT_ID,TEST_ZOOM_CLIENT_SECRET:runtime.TEST_ZOOM_ACCOUNT_2_CLIENT_SECRET};
    const policy = {...reviewedTestProviderPolicy,zoomAccount:second.account,zoomHost:second.host,zoomClient:second.client,
      protectedIdentities:{...reviewedTestProviderPolicy.protectedIdentities,
        zoomAccount:[...reviewedTestProviderPolicy.protectedIdentities.zoomAccount,reviewedTestProviderPolicy.zoomAccount],
        zoomHost:[...reviewedTestProviderPolicy.protectedIdentities.zoomHost,reviewedTestProviderPolicy.zoomHost],
        zoomClient:[...reviewedTestProviderPolicy.protectedIdentities.zoomClient,reviewedTestProviderPolicy.zoomClient]}};
    validateTestIntegrationConfiguration(selected,policy);
    return {runtime:selected,policy};
  }
  return { runtime, policy: reviewedTestProviderPolicy };
}

export function testProviderFetch(provider: 'zoom' | 'zoomToken' | 'google' | 'email', url: string, init: RequestInit = {}, runtime: Record<string, unknown> = env, accountKey: ZoomProviderAccountKey = 'ZOOM_ACCOUNT_1'): Promise<Response> {
  const configuration = testProviderConfiguration(runtime,accountKey);
  return createTestProviderExecutor(configuration.runtime, configuration.policy)[provider](url, init);
}

export function testEmailConfiguration(runtime: Record<string, unknown>) {
  const { policy } = testProviderConfiguration(runtime);
  return { apiKey: String(runtime.TEST_RESEND_API_KEY), from: policy.sender, baseUrl: new URL(policy.origin),
    testTransport: (url: string, init: RequestInit) => testProviderFetch('email', url, init, runtime) };
}
