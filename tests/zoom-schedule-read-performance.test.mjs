import assert from 'node:assert/strict';
import test from 'node:test';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';

const metadataRead = sql => sql.includes("action='ZOOM_RESTORE_PROVIDER'") ? 'restore'
  : sql.includes('SELECT l.* FROM lesson_calendar_links') ? 'links'
    : sql.includes("SELECT teacher_id,calendar_id,calendar_sync_default_enabled") ? 'connections' : null;

for (const postgres of [false, true]) test(`weekly schedule metadata reads overlap and preserve both account projections (${postgres ? 'Postgres' : 'SQLite'})`, async t => {
  const h = await zoomRepairFixture(t, postgres);
  const expected = await h.call('qa-admin', 'zoom-schedule');
  assert.equal(expected.status, 200);
  const prepare = h.db.prepare.bind(h.db), started = new Set();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  // A sequential implementation reaches only one metadata read before release.
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; release(); }, 200);
  t.after(() => clearTimeout(timeout));
  h.db.prepare = sql => {
    const statement = prepare(sql), name = metadataRead(sql);
    if (name) {
      const execute = statement.all.bind(statement);
      statement.all = async () => { started.add(name); if (started.size === 3) release(); await gate; return execute(); };
    }
    return statement;
  };
  const actual = await h.call('qa-admin', 'zoom-schedule');
  clearTimeout(timeout);
  assert.deepEqual([...started].sort(), ['connections', 'links', 'restore']);
  // Assert completion was unlocked by concurrency, not the fallback timer.
  assert.equal(timedOut, false);
  assert.deepEqual(actual, expected);
  assert.deepEqual(new Set(actual.body.items.map(row => row.provider_account_key)), new Set(['ZOOM_ACCOUNT_1', 'ZOOM_ACCOUNT_2']));
  assert.equal(h.calls.length, 0, 'schedule reads never contact Zoom');
});

for (const failure of ['restore', 'links', 'connections']) test(`failed ${failure} read cannot produce a successful calendar`, async t => {
  const h = await zoomRepairFixture(t), prepare = h.db.prepare.bind(h.db);
  h.db.prepare = sql => {
    const statement = prepare(sql);
    if (metadataRead(sql) === failure) statement.all = async () => { throw new Error('Synthetic database read failure'); };
    return statement;
  };
  const result = await h.call('qa-admin', 'zoom-schedule');
  assert.equal(result.status, 500);
  assert.equal(result.body.items, undefined);
  assert.equal(h.calls.length, 0);
});
