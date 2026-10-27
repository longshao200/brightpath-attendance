import { readAndCheckTestConfig } from './check-test-deployment.mjs';
import { collectTestReleaseEvidence, verifyTestReleaseEvidence, TEST_ACCOUNT } from './test-release-preflight.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

try {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--release-sha' || !/^[a-f0-9]{40}$/.test(args[1])
    || args[2] !== '--pull-request' || !/^[1-9][0-9]*$/.test(args[3])) throw new Error('Exact reviewed release SHA and PR required');
  const [sha,pr] = [args[1],Number(args[3])];
  readAndCheckTestConfig();
  const cwd = fileURLToPath(new URL('..',import.meta.url));
  if (execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim() !== sha) throw new Error('Checkout mismatch');
  execFileSync('git',['diff','HEAD','--exit-code'],{cwd,stdio:'ignore'});
  const evidence = await collectTestReleaseEvidence(sha,pr,process.env);
  verifyTestReleaseEvidence(evidence,sha);
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));
  const result = spawnSync(process.execPath,[wrangler,'deploy','--config','wrangler.test.jsonc','--strict','--var',`APPLICATION_VERSION:${sha}`],
    {cwd,stdio:'inherit',env:{...process.env,CLOUDFLARE_ACCOUNT_ID:TEST_ACCOUNT,WRANGLER_WRITE_LOGS:'false'}});
  if (result.status !== 0) throw new Error('Test Wrangler deployment failed');
} catch {
  console.error('TEST_DEPLOYMENT_BLOCKED: missing or failed reviewed-source, CI, resource, secret, admin or fresh private runtime preflight. No approval environment flag bypass is supported.');
  process.exitCode = 1;
}
