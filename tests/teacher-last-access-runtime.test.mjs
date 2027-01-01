import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { crossAccountFixture, strip } from './support/cross-account-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/^\uFEFF/, '');
const service = compile(strip(read('lib/account-activity.ts')), {}, 'return recordTeacherAccess;');

for (const pg of [false, true]) {
  const label = pg ? 'PostgreSQL' : 'SQLite';
  test(`${label}: real persistent-session Teacher foreground access is throttled atomically and Last Login stays unchanged`, async t => {
    const h = await crossAccountFixture(t, pg);
    await h.exec("UPDATE teachers SET last_login_at='2026-01-01T00:00:00Z' WHERE id='qa-junwei'");
    const before = (await h.exec("SELECT last_login_at FROM teachers WHERE id='qa-junwei'")).results;
    const user = await h.auth.requireUser(h.request('junwei', '/api/account/activity'));
    const now = new Date('2026-11-15T01:00:00Z');
    await Promise.all(Array.from({length: 4}, () => service(h.db, user, now)));
    await service(h.db, user, new Date(now.getTime() + 299999));
    assert.equal((await h.exec('SELECT last_access_at FROM account_activity')).results[0].last_access_at, now.toISOString());
    await service(h.db, user, new Date(now.getTime() + 300000));
    assert.equal((await h.exec('SELECT last_access_at FROM account_activity')).results[0].last_access_at, '2026-11-15T01:05:00.000Z');
    assert.deepEqual((await h.exec("SELECT last_login_at FROM teachers WHERE id='qa-junwei'")).results, before);
    assert.equal((await h.exec('SELECT count(*) AS n FROM auth_sessions')).results[0].n, 4);
  });
  test(`${label}: activity endpoint isolates Teachers, excludes impersonation/inactive accounts, and admin projection is protected`, async t => {
    const h = await crossAccountFixture(t, pg);
    const api = compile(strip(read('app/api/account/activity/route.ts')), { requireUser: h.auth.requireUser, getDb: () => h.db, recordTeacherAccess: service }, 'return {GET,POST};');
    const request = (actor, kind = 'foreground', origin = 'http://qa.local') => new Request('http://qa.local/api/account/activity', { method: 'POST', headers: { cookie: h.cookies[actor] ?? '', origin, 'Content-Type': 'application/json' }, body: JSON.stringify({kind, accountId: 'qa-ngck'}) });
    assert.equal((await api.POST(request(''))).status, 401);
    assert.equal((await api.POST(request('qa-admin'))).status, 403);
    assert.equal((await api.POST(request('junwei', 'poll'))).status, 400);
    assert.equal((await api.POST(request('junwei', 'foreground', 'https://evil.test'))).status, 403);
    assert.equal((await api.POST(request('junwei'))).status, 200);
    assert.deepEqual((await h.exec('SELECT account_id FROM account_activity')).results.map(r => r.account_id), ['qa-junwei']);
    assert.equal((await api.GET(h.request('junwei', '/api/account/activity'))).status, 403);
    const projection = await api.GET(h.request('qa-admin', '/api/account/activity'));
    assert.equal(projection.status, 200);
    assert.ok((await projection.json()).activity.find(r => r.teacher_id === 'qa-junwei').last_access_at);
    const fake = { id: 'qa-ngck', teacherId: 'qa-ngck', actorRole: 'MAIN_ADMIN', role: 'TEACHER', viewingAsTeacher: {id: 'qa-ngck'} };
    await service(h.db, fake);
    const ngck = await h.auth.requireUser(h.request('ngck', '/api/account/activity'));
    await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='qa-ngck'");
    await service(h.db, ngck);
    assert.equal((await api.POST(request('ngck'))).status, 401);
    assert.equal((await h.exec("SELECT count(*) AS n FROM account_activity WHERE account_id='qa-ngck'")).results[0].n, 0);
    await h.exec("UPDATE accounts SET status='DISABLED' WHERE id='qa-outsider'");
    assert.equal((await api.POST(request('qa-outsider'))).status, 401);
  });
}

test('foreground tracker ignores background and synthetic events and never polls', async () => {
  let cleanup, enabled = true, elapsed = 0;
  const requests = [], listeners = new Map();
  const document = { visibilityState: 'hidden', addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) };
  const window = { addEventListener: document.addEventListener, removeEventListener: document.removeEventListener };
  const source = read('components/account-activity.tsx').replace(/^import .*;\r?\n/gm, '').replace(/^'use client';\r?\n/, '').replace(/^export /gm, '');
  const javascript = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.React, module:ts.ModuleKind.CommonJS}}).outputText;
  const tracker = new Function('useEffect', 'document', 'window', 'performance', 'fetch', javascript + '; return ForegroundActivityTracker;')(
    fn => { if(enabled) cleanup = fn(); }, document, window, {now: () => elapsed}, (...args) => { requests.push(args); return Promise.resolve({ok:true}); }
  );
  tracker({enabled: true});
  assert.equal(requests.length, 0);
  document.visibilityState = 'visible'; listeners.get('visibilitychange')();
  assert.equal(requests.length, 1, 'persistent visible session restoration counts');
  elapsed = 300000; listeners.get('pointerdown')({isTrusted:false});
  assert.equal(requests.length, 1);
  listeners.get('keydown')({isTrusted:true}); assert.equal(requests.length, 2);
  listeners.get('focus')(); assert.equal(requests.length, 2);
  elapsed += 300000; document.visibilityState = 'hidden'; listeners.get('keydown')({isTrusted:true}); assert.equal(requests.length, 2);
  cleanup(); assert.equal(listeners.size, 0);
  enabled = false;
});

// Teacher Management table: Last Access (MYT) is the only access-time column.
const teacherManagementPage = homePageSource();
const TEACHER_HEADER_ANCHOR = '\n                        <TableHead>Teacher</TableHead>\n';

function teacherManagementTable() {
  const start = teacherManagementPage.indexOf(TEACHER_HEADER_ANCHOR);
  assert.ok(start > 0, 'Teacher Management table header is present');
  assert.equal(teacherManagementPage.indexOf(TEACHER_HEADER_ANCHOR, start + 1), -1, 'Teacher Management header anchor is unique');
  const end = teacherManagementPage.indexOf('</TableBody>', start);
  assert.ok(end > start, 'Teacher Management table body is present');
  const block = teacherManagementPage.slice(start, end);
  const headerEnd = block.indexOf('</TableHeader>');
  const headers = [...block.slice(0, headerEnd).matchAll(/<TableHead(?:\s[^>]*)?>([^<]*)<\/TableHead>/g)].map(m => m[1].trim());
  const rowStart = block.indexOf('<TableRow key={String(t.id)}>');
  assert.ok(rowStart > 0, 'Teacher row is present');
  const row = block.slice(rowStart, block.indexOf('</TableRow>', rowStart));
  const cells = row.split(/\n\s*<TableCell[\s>]/).length - 1;
  return { headers, row, cells };
}

test('Teacher Management shows Last Access (MYT) as the only access-time column', () => {
  const { headers, row, cells } = teacherManagementTable();
  assert.deepEqual(headers, ['Teacher', 'Email', 'Phone', 'Classes', 'Status', 'Last Access (MYT)', 'Actions']);
  assert.equal(cells, headers.length, 'each header has exactly one matching row cell');
  assert.doesNotMatch(row, /last_login_at|formatLastLogin/);
  assert.equal(row.match(/<TeacherLastAccess teacherId=\{t\.id\} accountId=\{user\.id\}\/>/g)?.length, 1);
  assert.doesNotMatch(teacherManagementPage, /Last Login|formatLastLogin/);
});

test('Removing the Last Login column preserves last_login_at, login writes, and five-minute activity tracking', () => {
  assert.match(read('app/api/auth/login/route.ts'), /last_login_at=CURRENT_TIMESTAMP/);
  assert.match(appRouteSource(), /t\.last_login_at/);
  const component = read('components/account-activity.tsx');
  assert.match(component, /export function TeacherLastAccess\(/);
  assert.match(component, /export function ForegroundActivityTracker\(/);
  assert.match(component, /< 300000/);
  assert.match(read('lib/account-activity.ts'), /now\.getTime\(\) - 300000/);
});

test('Online Users limits reads to Main Admin and rejects impersonation, spoofed writes and inactive staff', async t => {
  const h = await crossAccountFixture(t);
  const rows = new Map();
  const store = {
    recordPresence(account, age) { rows.set(account, Date.now() + 300000 - age); },
    recentStaff() { return Array.from(rows, ([account, expires]) => ({ account, expires })); },
  };
  const api = compile(strip(read('app/api/account/online/route.ts')), {
    requireUser: h.auth.requireUser, getDb: () => h.db,
    env: { TEACHER_UPDATES: { getByName: () => store } },
  }, 'return { GET, POST };');
  const path = '/api/account/online';
  const post = (actor, accountId, origin = 'http://qa.local', cookie = h.cookies[actor]) =>
    api.POST(new Request('http://qa.local' + path, {
      method: 'POST', headers: { cookie, origin }, body: JSON.stringify({ accountId, ageMs: 0 }),
    }));
  const list = async () => (await (await api.GET(h.request('qa-admin', path))).json()).users;
  assert.equal((await api.GET(h.request('junwei', path))).status, 403);
  assert.equal((await api.GET(new Request('http://qa.local' + path))).status, 401);
  assert.equal((await post('junwei', 'qa-admin')).status, 400);
  assert.equal((await post('junwei', 'qa-junwei', 'https://other.test')).status, 403);
  const view = await h.auth.createTeacherViewCookie(h.request('qa-admin', path), 'qa-junwei');
  const cookie = h.cookies['qa-admin'] + '; ' + view.split(';')[0];
  assert.equal((await post('qa-admin', 'qa-admin', 'http://qa.local', cookie)).status, 403);
  assert.equal((await api.GET(new Request('http://qa.local' + path, { headers: { cookie } }))).status, 403);
  assert.equal((await post('junwei', 'qa-junwei')).status, 204);
  assert.equal((await post('qa-admin', 'qa-admin')).status, 204);
  assert.deepEqual((await list()).map(row => row.role), ['TEACHER', 'MAIN_ADMIN']);
  await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='qa-junwei'");
  assert.deepEqual((await list()).map(row => row.id), ['qa-admin']);
  rows.set('qa-admin', Date.now());
  assert.deepEqual(await list(), []);
});

test('Presence SQL deduplicates devices, retains newest activity and expires at five minutes', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  let now = 1000000;
  let alarm = null;
  const storage = {
    sql: { exec(query, ...args) {
      const rows = database.prepare(query).all(...args);
      return { toArray: () => rows, one: () => rows[0] };
    } },
    getAlarm: () => alarm,
    setAlarm: time => { alarm = time; },
  };
  const Updates = compile(strip(read('lib/teacher-updates-object.ts')), {
    DurableObject: class { constructor(ctx) { this.ctx = ctx; } },
    Date: { now: () => now },
  }, 'return TeacherUpdates;');
  const channel = new Updates({ storage, blockConcurrencyWhile: fn => fn() }, {});
  await channel.recordPresence('a', 0);
  await channel.recordPresence('b', 100);
  now += 299999;
  assert.deepEqual((await channel.recentStaff()).map(row => row.account), ['a']);
  now++;
  assert.deepEqual(await channel.recentStaff(), []);
  await channel.recordPresence('a', 0);
  await channel.recordPresence('a', 20000);
  await channel.alarm();
  assert.equal(alarm, now + 300000);
  assert.equal((await channel.recentStaff()).length, 1);
  now = alarm;
  await channel.alarm();
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM presence').get().n, 0);
});
