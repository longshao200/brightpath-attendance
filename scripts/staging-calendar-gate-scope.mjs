import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

// Shared mutation/booking/materialization paths can change Calendar schema usage
// without having Calendar in their names. Keep these conservative dependencies.
export function calendarRelevantPath(path) {
  if (/^(drizzle(?:-postgres)?\/|db\/)/.test(path)) return true;
  if (/^(?:drizzle(?:\.postgres)?\.config\.|wrangler.*\.jsonc?$)/.test(path)) return true;
  if (['package.json', 'package-lock.json', '.github/workflows/deploy-staging.yml', 'scripts/staging-calendar-gate-scope.mjs', 'scripts/sites-env.sh'].includes(path)) return true;
  if (/^(lib|app|components|scripts|tests)\/.*(?:calendar|schema|migration|migrate|postgres)/i.test(path)) return true;
  return /^(?:app\/api\/(?:app|zoom-schedule|zoom-import)\/|lib\/(?:regular-lesson-materialization|zoom-one-off-booking|zoom-booking-archive|zoom-replacement-booking|zoom-class-lifecycle|zoom-class-sync|lesson-identity|lesson-time)\.)/.test(path);
}

export function calendarGateScope({ eventName, event, git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }) {
  // Manual runs have no reliable push range. Missing/shallow/re-written history
  // must never be mistaken for an unrelated change.
  if (eventName !== 'push') return { required: true, reason: 'MANUAL_OR_UNKNOWN_EVENT' };
  const { before, after } = event ?? {};
  const validSha = (sha) => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha);
  if (!validSha(before) || !validSha(after)) return { required: true, reason: 'PUSH_RANGE_UNAVAILABLE' };
  try {
    if (git(['rev-parse', 'HEAD']).trim() !== after) return { required: true, reason: 'CHECKOUT_RANGE_MISMATCH' };
    git(['merge-base', '--is-ancestor', before, after]);
    // --no-renames checks both old and new paths, including deleted files.
    const paths = git(['diff', '--name-only', '--no-renames', '-z', before, after, '--']).split('\0').filter(Boolean);
    const required = paths.some(calendarRelevantPath);
    return { required, reason: required ? 'RELATED_PATH_CHANGED' : 'UNRELATED_PUSH', changedFileCount: paths.length };
  } catch {
    return { required: true, reason: 'PUSH_DIFF_UNAVAILABLE' };
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let event;
  try { event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')); } catch { /* fail closed below */ }
  const result = calendarGateScope({ eventName: process.env.GITHUB_EVENT_NAME, event });
  console.log('staging_calendar_gate_scope', result);
  appendFileSync(process.env.GITHUB_OUTPUT, `required=${result.required}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Calendar schema gate scope\n${result.required ? 'Required: identity and read-only schema verification must pass before deployment.' : 'Skipped: this push contains no Calendar/schema/migration dependency changes. Runtime SCHEMA_NOT_READY protection remains active.'}\nReason: ${result.reason}\n`);
}
