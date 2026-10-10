import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { calendarGateScope, calendarRelevantPath } from '../scripts/staging-calendar-gate-scope.mjs';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'calendar-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init']); git(['config', 'user.name', 'QA']); git(['config', 'user.email', 'qa@example.invalid']);
  const commit = (path, text = 'fixture') => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), text); git(['add', '.']); git(['commit', '-m', 'QA']); return git(['rev-parse', 'HEAD']).trim(); };
  const before = commit('README.md');
  return { cwd, git, commit, before, scope: after => calendarGateScope({ eventName: 'push', event: { before, after }, git }) };
}

test('unrelated UI push skips gate and writes visible scope/output without reading credentials', t => {
  const h = fixture(t); const after = h.commit('components/student-search.tsx');
  assert.deepEqual(h.scope(after), { required: false, reason: 'UNRELATED_PUSH', changedFileCount: 1 });
  const eventPath = join(h.cwd, 'event.json'), output = join(h.cwd, 'output'), summary = join(h.cwd, 'summary');
  writeFileSync(eventPath, JSON.stringify({ before: h.before, after }));
  execFileSync(process.execPath, [resolve('scripts/staging-calendar-gate-scope.mjs')], { cwd: h.cwd, env: { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, stdio: 'pipe' });
  assert.equal(readFileSync(output, 'utf8'), 'required=false\n');
  assert.match(readFileSync(summary, 'utf8'), /Skipped:.*Runtime SCHEMA_NOT_READY/);
});
test('whole push includes earlier relevant commit even if final commit is unrelated', t => {
  const h = fixture(t); h.commit('drizzle-postgres/0020_calendar.sql');
  assert.equal(h.scope(h.commit('components/student-search.tsx')).required, true);
});
test('deletion and rename away from Calendar path still require gate', t => {
  const h = fixture(t); const before = h.commit('lib/google-calendar-sync.ts');
  h.git(['mv', 'lib/google-calendar-sync.ts', 'lib/unrelated.ts']); h.git(['commit', '-m', 'rename']);
  assert.equal(calendarGateScope({ eventName: 'push', event: { before, after: h.git(['rev-parse', 'HEAD']).trim() }, git: h.git }).required, true);
  h.commit('drizzle/0015_calendar.sql'); h.git(['rm', 'drizzle/0015_calendar.sql']); h.git(['commit', '-m', 'delete']);
  // Net-zero across both commits is unrelated; the deletion alone must be checked.
  assert.equal(calendarGateScope({ eventName: 'push', event: { before: h.git(['rev-parse', 'HEAD~1']).trim(), after: h.git(['rev-parse', 'HEAD']).trim() }, git: h.git }).required, true);
});
test('manual/missing/invalid/non-ancestor/history-failed ranges fail closed', t => {
  const h = fixture(t); const after = h.commit('app/page.tsx');
  for (const input of [
    { eventName: 'workflow_dispatch' }, { eventName: 'push' },
    { eventName: 'push', event: { before: '0'.repeat(40), after } },
    { eventName: 'push', event: { before: h.before, after: h.before }, git: h.git },
    { eventName: 'push', event: { before: 'f'.repeat(40), after }, git: h.git },
    { eventName: 'push', event: { before: h.before, after }, git: () => { throw new Error('missing history'); } },
  ]) assert.equal(calendarGateScope(input).required, true);
});
test('schema journals, Calendar UI/API/runtime and shared mutations/config require gate', () => {
  for (const path of ['db/schema.ts', 'drizzle/meta/_journal.json', 'drizzle-postgres/meta/_legacy-untracked.json', 'drizzle.postgres.config.ts', 'wrangler.staging.jsonc', 'package-lock.json', 'scripts/migrate-postgres-staging.mjs', 'scripts/verify-staging-calendar-schema.mjs', 'components/lesson-calendar-status.tsx', 'app/api/google-calendar/route.ts', 'app/api/app/route.ts', 'app/api/zoom-schedule/route.ts', 'lib/regular-lesson-materialization.ts', 'lib/zoom-one-off-booking.ts', '.github/workflows/deploy-staging.yml']) assert.equal(calendarRelevantPath(path), true, path);
  for (const path of ['app/page.tsx', 'components/attendance-history.tsx', 'docs/calendar-help.md', 'lib/student-search.mjs']) assert.equal(calendarRelevantPath(path), false, path);
});
test('actual workflow gates related changes and retains default failure blocking', () => {
  const workflow = readFileSync('.github/workflows/deploy-staging.yml', 'utf8');
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /id: calendar-scope\s+run: node scripts\/staging-calendar-gate-scope.mjs/);
  assert.match(workflow, /\(read-only\)\s+id: calendar-schema\s+if: steps.calendar-scope.outputs.required == 'true'\s+run: node scripts\/verify-staging-calendar-schema.mjs/);
  assert.doesNotMatch(workflow, /continue-on-error|always\(\)|db:migrate/);
  assert.ok(workflow.indexOf('Determine Calendar schema gate scope') < workflow.indexOf('Verify required Calendar schema'));
  assert.ok(workflow.indexOf('Verify required Calendar schema') < workflow.indexOf('Deploy staging Worker'));
});

 test('deployment expression allows unrelated success, blocks required failures and unknown scope', () => {
  const workflow = readFileSync('.github/workflows/deploy-staging.yml', 'utf8');
  const expression = workflow.match(/name: Deploy staging Worker\n\s+if: (.+)/)[1];
  const evaluate = new Function('steps', 'success', `return ${expression.replaceAll('steps.calendar-scope', "steps['calendar-scope']").replaceAll('steps.calendar-schema', "steps['calendar-schema']")}`);
  for (const [required, outcome, priorSuccess, expected] of [
    ['false', 'skipped', true, true], ['true', 'success', true, true],
    ['true', 'failure', false, false], ['true', 'failure', true, false],
    ['true', 'skipped', true, false], ['', 'skipped', true, false],
    [undefined, 'success', true, false], ['false', 'skipped', false, false],
  ]) assert.equal(evaluate({ 'calendar-scope': { outputs: { required } }, 'calendar-schema': { outcome } }, () => priorSuccess), expected);
});
