import assert from 'node:assert/strict';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { checkTestHyperdriveOrigin } from './check-test-deployment.mjs';
export const TEST_ACCOUNT = '0b2ea2ac2d92ca178fc2552f519af3ca';
export const TEST_WORKER = 'brightpath-attendance-test';
export function verifyTestReleaseEvidence(evidence, sha, now = Date.now()) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(evidence.account, TEST_ACCOUNT);
  const pr = evidence.pr;
  assert.equal(pr.base?.repo?.full_name, 'longshao200/brightpath-attendance');
  assert.equal(pr.base?.ref, 'main');
  assert.equal(pr.merged, true);
  assert.equal(pr.merge_commit_sha, sha);
  assert.equal(pr.merged_by?.type, 'User', 'Human review/merge required');
  assert.equal(evidence.mainSha, sha, 'Only latest merged main can deploy');
  assert.ok(evidence.runs.some(run => run.name === 'Validate BrightPath' && run.head_sha === pr.head.sha
    && run.status === 'completed' && run.conclusion === 'success'));
  checkTestHyperdriveOrigin(evidence.hyperdrive);
  assert.equal(evidence.hyperdrive.caching?.disabled, true);
  assert.ok(['require', 'verify-ca', 'verify-full'].includes(evidence.hyperdrive.mtls?.sslmode));
  assert.equal(evidence.bucket.name, TEST_RESOURCES.bucket);
  assert.equal(evidence.managedDomain.enabled, false);
  assert.deepEqual(evidence.customDomains.domains, []);
  assert.deepEqual(evidence.schedules.schedules, []);
  assert.deepEqual(evidence.secrets.map(s => s.name).sort(), ['TEST_RUNTIME_SQL_SIGNING_KEY']);
  const proof = evidence.runtimeProof;
  assert.equal(proof.probe, 'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1');
  assert.equal(proof.status, 'PASS');
  assert.equal(proof.releaseSha, sha);
  assert.equal(proof.hyperdrive, TEST_RESOURCES.hyperdrive);
  assert.equal(proof.project, TEST_RESOURCES.project);
  assert.equal(proof.role, TEST_RESOURCES.role);
  assert.equal(proof.tls, true);
  assert.equal(proof.signedSql, true);
  assert.equal(proof.testAdminCount, 1);
  const timestamp = Date.parse(proof.observedAt);
  assert.ok(Number.isFinite(timestamp) && timestamp <= now && now - timestamp < 15 * 60 * 1000, 'Fresh private runtime proof required');
}

export async function collectTestReleaseEvidence(sha, prNumber, environment, send = fetch) {
  assert.equal(environment.CLOUDFLARE_ACCOUNT_ID, TEST_ACCOUNT);
  assert.ok(environment.CLOUDFLARE_API_TOKEN, 'Secure Test-only Cloudflare credential required');
  const cf = async (path, body) => {
    const response = await send(`https://api.cloudflare.com/client/v4${path}`, {method: body ? 'POST' : 'GET',redirect:'error',
      headers:{authorization:`Bearer ${environment.CLOUDFLARE_API_TOKEN}`,'content-type':'application/json'},body:body ? JSON.stringify(body) : undefined});
    if (!response.ok) throw new Error('TEST_CLOUDFLARE_PREFLIGHT_FAILED');
    const json = await response.json();
    if (!json.success) throw new Error('TEST_CLOUDFLARE_PREFLIGHT_FAILED');
    return json.result;
  };
  const gh = async path => {
    const response = await send(`https://api.github.com/repos/longshao200/brightpath-attendance${path}`, {redirect:'error',headers:{accept:'application/vnd.github+json',
      ...(environment.GITHUB_TOKEN ? {authorization:`Bearer ${environment.GITHUB_TOKEN}`} : {})}});
    if (!response.ok) throw new Error('TEST_GITHUB_REVIEW_PREFLIGHT_FAILED');
    return response.json();
  };
  const root = `/accounts/${TEST_ACCOUNT}`;
  const worker = `${root}/workers/scripts/${TEST_WORKER}`;
  const bucketPath = `${root}/r2/buckets/${TEST_RESOURCES.bucket}`;
  const pr = await gh(`/pulls/${prNumber}`);
  const [main,runs,hyperdrive,bucket,managedDomain,customDomains,schedules,secrets,telemetry] = await Promise.all([
    gh('/git/ref/heads/main'),gh(`/actions/runs?head_sha=${encodeURIComponent(pr.head.sha)}&per_page=100`),
    cf(`${root}/hyperdrive/configs/${TEST_RESOURCES.hyperdrive}`),cf(bucketPath),cf(`${bucketPath}/domains/managed`),cf(`${bucketPath}/domains/custom`),
    cf(`${worker}/schedules`),cf(`${worker}/secrets`),
    cf(`${root}/workers/observability/telemetry/query`,{queryId:'brightpath-test-release-preflight',view:'events',dry:true,limit:20,
      timeframe:{from:Date.now()-15*60*1000,to:Date.now()},parameters:{datasets:[],filters:[{key:'$metadata.service',operation:'eq',type:'string',value:'brightpath-test-release-preflight'}]}}),
  ]);
  const runtimeProof = telemetry.events?.events?.map(event => event.source).find(source => source?.probe === 'BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1' && source.releaseSha === sha);
  return {account:TEST_ACCOUNT,pr,mainSha:main.object.sha,runs:runs.workflow_runs,hyperdrive,bucket,managedDomain,customDomains,schedules,secrets,runtimeProof};
}
