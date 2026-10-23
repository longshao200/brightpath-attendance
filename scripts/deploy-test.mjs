import { readAndCheckTestConfig } from './check-test-deployment.mjs';

readAndCheckTestConfig();
// Deliberately no subprocess or Cloudflare API call. A boolean attestation
// cannot prove database origins, provider ownership or absence of live tokens.
throw new Error('TEST_DEPLOYMENT_BLOCKED: approve and review isolated DB, Hyperdrive, R2, credentials, callbacks and cron/provider evidence before implementing the test-only Wrangler invocation.');
