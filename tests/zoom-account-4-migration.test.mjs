import { homePageSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { ZoomTokenCache } from '../lib/zoom-token-cache.mjs';
import { zoomAccountMigrationId } from '../lib/zoom-account-migration.mjs';
import { zoomAccountInventory } from '../lib/zoom-account-inventory.mjs';
import { zoomSlotLines } from '../lib/zoom-slot-lines.mjs';
import { linkedPlatformLabel } from '../lib/zoom-platform-label.mjs';
import { initializeTestSchema, loadTestBootstrapPlan, pgliteSession } from '../scripts/bootstrap-test-database.mjs';
import { inventoryStagingZoomAccountMigration } from '../scripts/inventory-staging-zoom-account-migration.mjs';
import {
  ZOOM_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, zoomAccountRequiresHostIdentity, zoomProviderAccountLabel, zoomProviderAccountShortLabel,
} from '../lib/zoom-provider-accounts.mjs';

// Zoom Account 4 is the new Zoom Account 2 (Decision Log 2026-11-30). It is a
// separate provider identity; the legacy ZOOM_ACCOUNT_2 stays addressable until
// every Class has moved and a separate cleanup decision retires it.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const plain = row => row && {...row};

test('registry: Account 4 is "Zoom Account 2" and the legacy Account 2 stays a separate identity', () => {
  assert.deepEqual(ZOOM_PROVIDER_ACCOUNTS.map(({key, label}) => [key, label]), [
    ['ZOOM_ACCOUNT_1','Zoom Account 1'], ['ZOOM_ACCOUNT_4','Zoom Account 2'], ['ZOOM_ACCOUNT_3','Zoom Account 3'], ['ZOOM_ACCOUNT_2','Zoom Account 2 (Old)'],
  ]);
  assert.equal(isZoomProviderAccountKey('ZOOM_ACCOUNT_4'), true);
  assert.equal(isZoomProviderAccountKey('ZOOM_ACCOUNT_2'), true);
  assert.equal(isZoomProviderAccountKey('ZOOM_ACCOUNT_5'), false);
  assert.equal(zoomProviderAccountLabel('ZOOM_ACCOUNT_4'), 'Zoom Account 2');
  assert.equal(zoomProviderAccountShortLabel('ZOOM_ACCOUNT_4'), 'Zoom 2');
  assert.equal(ZOOM_PROVIDER_ACCOUNTS.find(row => row.key === 'ZOOM_ACCOUNT_4').replaces, 'ZOOM_ACCOUNT_2');
  assert.equal(ZOOM_PROVIDER_ACCOUNTS.find(row => row.key === 'ZOOM_ACCOUNT_2').legacy, true);
  // Accounts 3 and 4 verify the saved host as well as the meeting ID; 1 and 2 keep their existing rule.
  assert.deepEqual(ZOOM_PROVIDER_ACCOUNTS.map(({key}) => zoomAccountRequiresHostIdentity(key)), [false, true, true, false]);
  // Short Platform labels keep both Account 2 identities apart.
  const data = {weeklySlots: [], slotProviderMappings: [], legacyZoomMappings: []};
  assert.equal(linkedPlatformLabel({platform_type:'ZOOM', provider_account_key:'ZOOM_ACCOUNT_4', type:'EXTRA'}, data), 'Zoom 2');
  assert.equal(linkedPlatformLabel({platform_type:'ZOOM', provider_account_key:'ZOOM_ACCOUNT_2', type:'EXTRA'}, data), 'Zoom 2 (Old)');
});

test('Class Detail Zoom line shows the account label, never the internal key', async () => {
  const page = await homePageSource();
  const expression = page.match(/>Zoom · \{line\.weekdays\.map\(\(weekday\) => WEEKDAYS\[weekday\]\)\.join\(", "\)\} · \{([^{}]+)\}/)?.[1];
  assert.ok(expression);
  const show = mapping => new Function('line', 'zoomProviderAccountLabel', `return ${expression}`)(zoomSlotLines([{slot:{id:'qa-slot',weekday:4},mapping}], 'QA')[0], zoomProviderAccountLabel);
  assert.equal(show({provider_account_key:'ZOOM_ACCOUNT_4'}), 'Zoom Account 2');
  assert.equal(show({provider_account_key:'ZOOM_ACCOUNT_2'}), 'Zoom Account 2 (Old)');
  assert.equal(show({provider_account_key:'ZOOM_ACCOUNT_1'}), 'Zoom Account 1');
  assert.equal(show(undefined), 'Account pending');
});

async function zoomApi(overrides = {}) {
  const env = {
    ENVIRONMENT: 'staging',
    ZOOM_ACCOUNT_ID: 'synthetic-1', ZOOM_CLIENT_ID: 'client-1', ZOOM_CLIENT_SECRET: 'fixture-1',
    ZOOM_ACCOUNT_2_ACCOUNT_ID: 'synthetic-2', ZOOM_ACCOUNT_2_CLIENT_ID: 'client-2', ZOOM_ACCOUNT_2_CLIENT_SECRET: 'fixture-2',
    ZOOM_ACCOUNT_3_ACCOUNT_ID: 'synthetic-3', ZOOM_ACCOUNT_3_CLIENT_ID: 'client-3', ZOOM_ACCOUNT_3_CLIENT_SECRET: 'fixture-3',
    ZOOM_ACCOUNT_4_ACCOUNT_ID: 'synthetic-4', ZOOM_ACCOUNT_4_CLIENT_ID: 'client-4', ZOOM_ACCOUNT_4_CLIENT_SECRET: 'fixture-4',
    ...overrides,
  };
  const grants = [];
  const fetch = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.hostname, 'zoom.us');
    const slot = options.body.get('account_id').at(-1);
    grants.push({ accountId: options.body.get('account_id'), authorization: options.headers.authorization });
    if (options.headers.authorization !== `Basic ${btoa(`client-${slot}:fixture-${slot}`)}`) return Response.json({ code: 124 }, { status: 401 });
    return Response.json({ access_token: `token-${slot}`, expires_in: 3600 });
  };
  const source = (await read('lib/zoom-api.ts')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const api = compile(source, { env, ZoomTokenCache, fetch, isZoomProviderAccountKey, console: { info() {} } }, 'return {zoomConfig, getZoomAccessToken};');
  return { api, env, grants };
}

test('credential resolver: Account 4 reads only ZOOM_ACCOUNT_4_* and never falls back to the legacy Account 2 bindings', async () => {
  const { api, env, grants } = await zoomApi();
  assert.deepEqual(api.zoomConfig('ZOOM_ACCOUNT_4', env), { accountId: 'synthetic-4', clientId: 'client-4', clientSecret: 'fixture-4' });
  assert.deepEqual(api.zoomConfig('ZOOM_ACCOUNT_2', env), { accountId: 'synthetic-2', clientId: 'client-2', clientSecret: 'fixture-2' });
  // Missing Account 4 bindings fail closed even though Account 2 is configured, and the reverse.
  for (const name of ['ZOOM_ACCOUNT_4_ACCOUNT_ID', 'ZOOM_ACCOUNT_4_CLIENT_ID', 'ZOOM_ACCOUNT_4_CLIENT_SECRET']) {
    assert.throws(() => api.zoomConfig('ZOOM_ACCOUNT_4', { ...env, [name]: '' }), /zoom_not_configured/);
  }
  assert.throws(() => api.zoomConfig('ZOOM_ACCOUNT_2', { ...env, ZOOM_ACCOUNT_2_CLIENT_SECRET: '' }), /zoom_not_configured/);
  assert.throws(() => api.zoomConfig('ZOOM_ACCOUNT_5', env), /zoom_provider_account_invalid/);
  // OAuth tokens are cached per account: Account 4 never reuses an Account 2 token.
  assert.equal(await api.getZoomAccessToken('ZOOM_ACCOUNT_2'), 'token-2');
  assert.equal(await api.getZoomAccessToken('ZOOM_ACCOUNT_4'), 'token-4');
  assert.equal(await api.getZoomAccessToken('ZOOM_ACCOUNT_4'), 'token-4');
  assert.deepEqual(grants.map(row => row.accountId), ['synthetic-2', 'synthetic-4']);
  await assert.rejects(api.getZoomAccessToken('ZOOM_ACCOUNT_4', { ...env, ZOOM_ACCOUNT_4_CLIENT_SECRET: 'wrong' }), error => error.status === 401);
});

test('Worker env, staging secret declarations and the read-only verifier name all three Account 4 bindings', async () => {
  const [worker, wrangler, verifier] = await Promise.all([read('worker/index.ts'), read('wrangler.staging.jsonc'), read('scripts/verify-staging-zoom-provider-identity.mjs')]);
  for (const name of ['ZOOM_ACCOUNT_4_ACCOUNT_ID', 'ZOOM_ACCOUNT_4_CLIENT_ID', 'ZOOM_ACCOUNT_4_CLIENT_SECRET']) {
    assert.match(worker, new RegExp(`${name}\\?: string`));
    assert.match(wrangler, new RegExp(`"${name}"`));
    assert.match(verifier, new RegExp(`"${name}"`));
  }
  // Legacy Account 2 bindings stay declared.
  for (const name of ['ZOOM_ACCOUNT_2_ACCOUNT_ID', 'ZOOM_ACCOUNT_2_CLIENT_ID', 'ZOOM_ACCOUNT_2_CLIENT_SECRET']) assert.match(wrangler, new RegExp(`"${name}"`));
  assert.match(verifier, /account4BindingsDeclared/);
  assert.match(verifier, /account4BindingsPresent/);
  // Scheduled Extras run when only Account 4 is configured.
  assert.match(worker, /env\.ZOOM_ACCOUNT_4_ACCOUNT_ID\) ctx\.waitUntil\(processApprovedZoomExtras/);
});

// ---------------------------------------------------------------------------
// Database constraints and migration ordering

const journal = async folder => JSON.parse(await read(`${folder}/meta/_journal.json`)).entries;
const statements = sql => sql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean);

test('migration ordering: Account 4 follows Platform overrides and precedes teacher display order in both chains', async () => {
  for (const [folder, tag, previous] of [['drizzle', '0033_zoom_account_4', '0032_lesson_platform_override'], ['drizzle-postgres', '0039_zoom_account_4', '0038_lesson_platform_override']]) {
    const entries = await journal(folder);
    const position = entries.findIndex(entry => entry.tag === tag);
    assert.ok(position > 0);
    const orderTag = folder === 'drizzle' ? '0034_class_teacher_display_order' : '0040_class_teacher_display_order';
    assert.equal(entries[position + 1].tag, orderTag);
    assert.equal(entries[position - 1].tag, previous);
    assert.deepEqual(entries.map(row => row.idx), entries.map((_, index) => index));
    for (let index = 1; index < entries.length; index++) assert.ok(entries[index].when > entries[index - 1].when, `${folder} ${entries[index].tag} must sort after ${entries[index - 1].tag}`);
    const files = (await readdir(new URL(`../${folder}/`, import.meta.url))).filter(name => name.endsWith('.sql')).sort();
    assert.equal(files[files.indexOf(`${tag}.sql`) + 1], `${orderTag}.sql`);
  }
  const manifest = JSON.parse(await read('scripts/test-bootstrap-manifest.json'));
  assert.equal(manifest.migrations.find(row => row.tag === '0039_zoom_account_4')?.kind, 'journal');
  assert.deepEqual(manifest.journal[34], { idx: 34, tag: '0039_zoom_account_4', when: (await journal('drizzle-postgres'))[34].when });
  // Migrations only widen CHECK constraints. They never rewrite provider keys.
  for (const path of ['drizzle/0033_zoom_account_4.sql', 'drizzle-postgres/0039_zoom_account_4.sql']) {
    const sql = await read(path);
    for (const statement of statements(sql)) assert.doesNotMatch(statement.replace(/^--.*$/gm, '').trim(), /^(?:UPDATE|DELETE)\b/i);
  }
});

// Same order the runtime harnesses use: every SQLite migration file, sorted by name.
async function sqliteMigrations() {
  return (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort().map(name => name.slice(0, -4));
}
function sqliteDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  return { sqlite, async apply(tags) { for (const tag of tags) sqlite.exec(await read(`drizzle/${tag}.sql`)); } };
}

test('SQLite 0033 rebuild keeps every existing row, index, foreign key and Platform trigger, and accepts Account 4', async () => {
  const tags = await sqliteMigrations();
  const position = tags.indexOf('0033_zoom_account_4');
  const before = tags.slice(0, position), last = tags[position];
  assert.equal(last, '0033_zoom_account_4');
  assert.equal(before.at(-1), '0032_lesson_platform_override');
  const { sqlite, apply } = sqliteDatabase();
  await apply(before);
  sqlite.exec(`INSERT INTO teachers(id,english_name,email,status) VALUES('t1','T1','t1@example.test','ACTIVE');
    INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES('c1','C1','Math','t1',1,'2026-12-07','09:00','10:00');
    INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time) VALUES('s1','c1',1,'2026-12-07','09:00','10:00');`);
  sqlite.exec(`INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition) VALUES
      ('ZOOM_ACCOUNT_1','111','c1',NULL,'h1','LINKED'),('ZOOM_ACCOUNT_2','222','c1','s1','h2','LINKED'),('ZOOM_ACCOUNT_3','333',NULL,NULL,'h3','IGNORED');
    INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id,original_platform_type) VALUES
      ('b1','c1','t1','EXTRA','2026-12-08','09:00','10:00','ZOOM_ACCOUNT_2','9001','ZOOM'),('b2','c1','t1','REPLACEMENT','2026-12-09','09:00','10:00',NULL,NULL,NULL);`);
  const snapshot = () => ({
    mappings: sqlite.prepare('SELECT * FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id').all().map(plain),
    bookings: sqlite.prepare('SELECT * FROM zoom_booking_requests ORDER BY id').all().map(plain),
  });
  const objects = () => sqlite.prepare("SELECT type,name,tbl_name FROM sqlite_master WHERE tbl_name IN ('zoom_class_mappings','zoom_booking_requests') AND name NOT LIKE 'sqlite_autoindex%' ORDER BY type,name").all().map(plain);
  const rows = snapshot(), schemaObjects = objects();
  await apply([last]);
  assert.deepEqual(snapshot(), rows);
  assert.deepEqual(objects(), schemaObjects);
  assert.ok(schemaObjects.some(row => row.name === 'zoom_booking_requests_original_platform_insert_check'));
  assert.ok(schemaObjects.some(row => row.name === 'zoom_class_mappings_linked_slot_unique'));
  // Account 4 is accepted on both tables; unknown keys and invalid Platforms are still rejected.
  sqlite.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,disposition) VALUES('ZOOM_ACCOUNT_4','222',NULL,'IGNORED')");
  sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id) VALUES('b3','c1','t1','EXTRA','2026-12-10','09:00','10:00','ZOOM_ACCOUNT_4','9001')");
  assert.throws(() => sqlite.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,disposition) VALUES('ZOOM_ACCOUNT_5','1','c1','LINKED')"), /CHECK constraint/);
  assert.throws(() => sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key) VALUES('b4','c1','t1','EXTRA','2026-12-10','09:00','10:00','ZOOM_ACCOUNT_5')"), /CHECK constraint/);
  assert.throws(() => sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,original_platform_type) VALUES('b5','c1','t1','EXTRA','2026-12-10','09:00','10:00','FAX')"), /invalid original platform/);
  // The same meeting ID on Account 2 and Account 4 is two identities, and ONE_OFF identity stays unique per account.
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM zoom_class_mappings WHERE zoom_meeting_id='222'").get().n, 2);
  assert.throws(() => sqlite.exec("INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id) VALUES('b6','c1','t1','EXTRA','2026-12-11','09:00','10:00','ZOOM_ACCOUNT_4','9001')"), /UNIQUE/);
  assert.equal(sqlite.prepare('PRAGMA foreign_key_check').all().length, 0);
  sqlite.close();
});

test('PostgreSQL 0039 widens both CHECK constraints after 0038 and keeps the legacy Account 2 key valid', async () => {
  const db = new PGlite();
  try {
    const plan = await loadTestBootstrapPlan();
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
    assert.equal((await initializeTestSchema(pgliteSession(db), plan)).initialized, true);
    const { rows } = await db.query(`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname IN ('zoom_class_mappings_provider_account_check','zoom_booking_requests_provider_account_check') ORDER BY conname`);
    assert.equal(rows.length, 2);
    for (const row of rows) for (const key of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4']) assert.match(row.definition, new RegExp(`'${key}'`));
    await db.exec(`INSERT INTO brightpath.teachers(id,english_name,email) VALUES('t1','T1','t1@example.invalid');
      INSERT INTO brightpath.classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time) VALUES('c1','C1','Math','t1',1,'2026-12-07','09:00','10:00');
      INSERT INTO brightpath.zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,disposition) VALUES('ZOOM_ACCOUNT_2','222','c1','LINKED');`);
    await db.exec("INSERT INTO brightpath.zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,disposition) VALUES('ZOOM_ACCOUNT_4','222',NULL,'IGNORED')");
    await db.exec("INSERT INTO brightpath.zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key,provider_meeting_id) VALUES('b1','c1','t1','EXTRA','2026-12-08','09:00','10:00','ZOOM_ACCOUNT_4','9001')");
    await assert.rejects(db.exec("INSERT INTO brightpath.zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,disposition) VALUES('ZOOM_ACCOUNT_5','1',NULL,'IGNORED')"), /check constraint/);
    await assert.rejects(db.exec("INSERT INTO brightpath.zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_account_key) VALUES('b2','c1','t1','EXTRA','2026-12-08','09:00','10:00','ZOOM_ACCOUNT_5')"), /check constraint/);
  } finally { await db.close(); }
});

// ---------------------------------------------------------------------------
// Inventory before migration (read-only)

const fixtureRows = {
  today: '2026-12-01',
  classes: [{id:'c-active',name:'Active',status:'ACTIVE'},{id:'c-archived',name:'Archived',status:'ARCHIVED'},{id:'c-legacy',name:'Legacy',status:'ACTIVE'},{id:'c-pending',name:'Pending',status:'ACTIVE'},{id:'c-moved',name:'Moved',status:'ACTIVE'}],
  mappings: [
    {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'201',class_id:'c-active',class_slot_id:'s-active',zoom_host_id:'h',disposition:'LINKED'},
    {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'202',class_id:'c-archived',class_slot_id:'s-archived',zoom_host_id:'h',disposition:'LINKED'},
    {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'203',class_id:'c-legacy',class_slot_id:null,zoom_host_id:'h',disposition:'LINKED'},
    {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'204',class_id:'c-pending',class_slot_id:'s-pending',zoom_host_id:'h',disposition:'LINKED'},
    {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'205',class_id:null,class_slot_id:null,zoom_host_id:'h',disposition:'IGNORED'},
    {provider_account_key:'ZOOM_ACCOUNT_4',zoom_meeting_id:'401',class_id:'c-moved',class_slot_id:'s-moved',zoom_host_id:'h',disposition:'LINKED'},
  ],
  slotPointers: [
    {slot_id:'s-active',class_id:'c-active',provider:'ZOOM',provider_account_key:'ZOOM_ACCOUNT_2',external_resource_id:'201',status:'ACTIVE'},
    {slot_id:'s-archived',class_id:'c-archived',provider:'ZOOM',provider_account_key:'ZOOM_ACCOUNT_2',external_resource_id:'202',status:'ACTIVE'},
    {slot_id:'s-pending',class_id:'c-pending',provider:'ZOOM',provider_account_key:'ZOOM_ACCOUNT_4',external_resource_id:'204',status:'DISABLED'},
    {slot_id:'s-orphan',class_id:'c-active',provider:'ZOOM',provider_account_key:'ZOOM_ACCOUNT_2',external_resource_id:'299',status:'ACTIVE'},
  ],
  bookings: [
    {id:'bk-future',class_id:'c-active',lesson_type:'REPLACEMENT',lesson_date:'2026-12-05',status:'BOOKED',provider_status:'BOOKED',provider_account_key:'ZOOM_ACCOUNT_2',provider_meeting_id:'8001',provider_meeting_kind:'ONE_OFF'},
    {id:'bk-past',class_id:'c-active',lesson_type:'EXTRA',lesson_date:'2026-11-20',status:'BOOKED',provider_status:'BOOKED',provider_account_key:'ZOOM_ACCOUNT_2',provider_meeting_id:'8002',provider_meeting_kind:'ONE_OFF'},
    {id:'bk-cancelled',class_id:'c-active',lesson_type:'EXTRA',lesson_date:'2026-12-20',status:'CANCELLED',provider_status:'CANCELLED',provider_account_key:'ZOOM_ACCOUNT_2',provider_meeting_id:'8003',provider_meeting_kind:'ONE_OFF'},
    {id:'bk-other',class_id:'c-active',lesson_type:'EXTRA',lesson_date:'2026-12-20',status:'BOOKED',provider_status:'BOOKED',provider_account_key:'ZOOM_ACCOUNT_1',provider_meeting_id:'8004',provider_meeting_kind:'ONE_OFF'},
  ],
  receipts: [
    {id:zoomAccountMigrationId('c-pending','ZOOM_ACCOUNT_2','204','ZOOM_ACCOUNT_4'),action:'ZOOM_ACCOUNT_MIGRATION',metadata:JSON.stringify({phase:'CREATED',classId:'c-pending',fromAccount:'ZOOM_ACCOUNT_2',fromMeetingId:'204',toAccount:'ZOOM_ACCOUNT_4',meetingId:'402'})},
    {id:zoomAccountMigrationId('c-moved','ZOOM_ACCOUNT_2','206','ZOOM_ACCOUNT_4'),action:'ZOOM_ACCOUNT_MIGRATION',metadata:JSON.stringify({phase:'COMMITTED',classId:'c-moved',fromAccount:'ZOOM_ACCOUNT_2',fromMeetingId:'206',toAccount:'ZOOM_ACCOUNT_4',meetingId:'401',oldMeetingRetained:true})},
    {id:'zoom-replacement-booking:bk-future',action:'ZOOM_REPLACEMENT_BOOKING',metadata:JSON.stringify({account:'ZOOM_ACCOUNT_2',meetingId:'8001',hostId:'h'})},
    {id:'zoom-restored-provider:x',action:'ZOOM_RESTORE_PROVIDER',metadata:JSON.stringify({providerAccountKey:'ZOOM_ACCOUNT_1'})},
  ],
};

test('inventory sorts legacy Account 2 Classes into migrate, in-progress and review, and never treats Bookings or receipts as Class meetings', () => {
  const input = structuredClone(fixtureRows);
  const result = zoomAccountInventory(input);
  assert.deepEqual(input, fixtureRows, 'inventory must not mutate the rows it reads');
  assert.deepEqual(result.classMeetings.map(row => [row.classId, row.meetingId, row.plan, row.reasons]), [
    ['c-active','201','MIGRATE',[]],
    ['c-archived','202','REVIEW',['CLASS_ARCHIVED']],
    ['c-legacy','203','REVIEW',['LEGACY_CLASS_LEVEL_MAPPING','NO_WEEKLY_SCHEDULE_POINTER']],
    ['c-pending','204','IN_PROGRESS',[]],
  ]);
  assert.deepEqual(result.classMeetings.find(row => row.classId === 'c-pending').openMigrationIds, [zoomAccountMigrationId('c-pending','ZOOM_ACCOUNT_2','204','ZOOM_ACCOUNT_4')]);
  assert.deepEqual(result.orphanSlotPointers.map(row => [row.slotId, row.plan]), [['s-orphan','REVIEW']]);
  // Bookings are occurrence-specific: live ones need review, the rest stay as history. Account 1 is excluded.
  assert.deepEqual(result.bookings.map(row => [row.bookingId, row.plan]), [['bk-past','HISTORICAL_RETAIN'],['bk-future','OCCURRENCE_REVIEW'],['bk-cancelled','HISTORICAL_RETAIN']]);
  assert.deepEqual(result.summary, {
    linkedClassMeetings: 4, migrate: 1, inProgress: 1, review: 2, ignoredMappings: 1, orphanSlotPointers: 1,
    bookings: 3, liveBookings: 1, historicalBookings: 2, openMigrations: 1, committedMigrationsFromSource: 1,
    otherReceipts: { ZOOM_REPLACEMENT_BOOKING: 1 }, liveDependenciesRemain: true,
  });
  // Output carries no host IDs.
  assert.doesNotMatch(JSON.stringify(result), /"zoom_host_id"|"hostId"/);
  assert.throws(() => zoomAccountInventory({ ...fixtureRows, targetAccount: 'ZOOM_ACCOUNT_2' }), /zoom_inventory_accounts_invalid/);
  assert.throws(() => zoomAccountInventory({ ...fixtureRows, today: '' }), /zoom_inventory_today_invalid/);
});

test('staging inventory script runs every query inside one READ ONLY transaction and always rolls back', async () => {
  const queries = [];
  const client = {
    async connect() {}, async end() { queries.push('END'); },
    async query(sql, values) {
      queries.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
      if (/FROM brightpath\.zoom_class_mappings WHERE provider_account_key=\$1 ORDER/.test(sql)) return { rows: fixtureRows.mappings.filter(row => row.provider_account_key === values[0]) };
      if (/class_slot_provider_mappings/.test(sql)) return { rows: fixtureRows.slotPointers };
      if (/zoom_booking_requests/.test(sql)) return { rows: fixtureRows.bookings.filter(row => row.provider_account_key === values[0]) };
      if (/audit_logs/.test(sql)) { assert.equal(values[0], '%"ZOOM_ACCOUNT_2"%'); return { rows: fixtureRows.receipts }; }
      if (/FROM brightpath\.classes/.test(sql)) return { rows: fixtureRows.classes.filter(row => values[0].includes(row.id)) };
      return { rows: [] };
    },
  };
  const result = await inventoryStagingZoomAccountMigration({ connectionString: 'postgres://synthetic', today: fixtureRows.today, createClient: () => client });
  assert.equal(queries[0], 'BEGIN TRANSACTION');
  assert.deepEqual(queries.slice(-2), ['ROLLBACK', 'END']);
  assert.equal(result.summary.migrate, 1);
  await assert.rejects(inventoryStagingZoomAccountMigration({ connectionString: '' }), /staging_database_connection_unavailable/);
  const [script, workflow] = await Promise.all([read('scripts/inventory-staging-zoom-account-migration.mjs'), read('.github/workflows/inventory-staging-zoom-account-migration.yml')]);
  assert.match(script, /BEGIN TRANSACTION READ ONLY/);
  assert.doesNotMatch(script, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE)\b/);
  assert.doesNotMatch(script, /zoom\.us|getZoomAccessToken|fetch\(/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: staging/);
  assert.doesNotMatch(workflow, /deploy|migrate:|wrangler|CLOUDFLARE_API_TOKEN/i);
});

// ---------------------------------------------------------------------------
// Moving a Class from legacy Zoom Account 2 to the new Zoom Account 2

const slots = async (h, accounts = {}) => (await h.exec(`SELECT ws.*,pm.provider_account_key FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id WHERE ws.class_id='qa-fixed' ORDER BY ws.id`)).results
  .map(row => ({id:row.id,startDate:String(row.start_date).slice(0,10),startTime:String(row.start_time).slice(0,5),endTime:String(row.end_time).slice(0,5),platformType:'ZOOM',providerAccountKey:accounts[row.id]??row.provider_account_key,assignmentMode:row.assignment_mode,teacherIds:row.assignment_mode==='FIXED'?['qa-junwei']:[],status:'ACTIVE'}));
const edit = async (h, accounts, actor = 'qa-admin') => h.call(actor,'app',{action:'edit_class',classId:'qa-fixed',name:'QA Zoom',subject:'Math',teacherIds:['qa-junwei','qa-ngck'],startDate:h.today,startTime:'09:00',endTime:'10:00',calendarSyncEnabled:false,weeklySlots:await slots(h,accounts)});
const sync = (h, changedZoomSlotIds) => h.call('qa-admin','app',{action:'sync_saved_class_zoom',classId:'qa-fixed',...(changedZoomSlotIds?{changedZoomSlotIds}:{})});
const retry = h => h.call('qa-admin','app',{action:'retry_zoom_class_setup',classId:'qa-fixed'});
const mapping = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,disposition FROM zoom_class_mappings WHERE class_id='qa-fixed' AND class_slot_id=?",[slotId])).results[0]);
const pointer = async (h, slotId = 'qa-fixed-slot') => plain((await h.exec("SELECT provider_account_key,external_resource_id,status FROM class_slot_provider_mappings WHERE slot_id=?",[slotId])).results[0]);
const rows = async (h, queries) => Promise.all(queries.map(async sql => (await h.exec(sql)).results.map(plain)));
// Lesson Notes live on attendance_sessions.lesson_note.
const attendance = h => rows(h, ['SELECT * FROM attendance_records ORDER BY id','SELECT * FROM attendance_sessions ORDER BY id','SELECT * FROM lesson_calendar_links ORDER BY id']);
const schedule = h => rows(h, ['SELECT * FROM lesson_instances ORDER BY id','SELECT id,class_id,weekday,start_date,start_time,end_time,status FROM class_weekly_slots ORDER BY id']);
const migrationId = zoomAccountMigrationId('qa-fixed','ZOOM_ACCOUNT_2','6262','ZOOM_ACCOUNT_4');
const receipt = async h => { const row = (await h.exec('SELECT metadata FROM audit_logs WHERE id=?',[migrationId])).results[0]; return row ? JSON.parse(row.metadata) : null; };
const legacyWrites = h => h.calls.filter(call => call.account==='ZOOM_ACCOUNT_2' && call.method!=='GET');

// The fixed slot starts on legacy Account 2 meeting 6262, with a held lesson and a Lesson Note.
async function legacyAccount2Class(t, postgres) {
  const h = await zoomRepairFixture(t, postgres);
  h.meetings.set('ZOOM_ACCOUNT_2:6262', {...structuredClone(h.meetings.get('ZOOM_ACCOUNT_1:5151')),id:6262,join_url:'https://zoom.us/j/6262?pwd=qa'});
  h.meetings.delete('ZOOM_ACCOUNT_1:5151');
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_2',zoom_meeting_id='6262' WHERE class_id='qa-fixed' AND class_slot_id='qa-fixed-slot'");
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_2',external_resource_id='6262' WHERE slot_id='qa-fixed-slot'");
  const held = h.deps.addDays(h.today, -7);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-a4-held','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','COMPLETED',?,'09:00','10:00',0)", [held]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES('qa-a4-session','qa-a4-held','qa-fixed','qa-junwei','qa-a4-hash','QA4','CLOSED','Covered chapter 4',?,?)", [`${held}T03:00:00Z`, `${held}T03:00:00Z`]);
  return h;
}

const inventoryOf = async h => zoomAccountInventory({
  today: h.today,
  classes: (await h.exec("SELECT id,name,status FROM classes")).results.map(plain),
  mappings: (await h.exec("SELECT * FROM zoom_class_mappings")).results.map(plain),
  slotPointers: (await h.exec("SELECT pm.slot_id,ws.class_id,pm.provider,pm.provider_account_key,pm.external_resource_id,pm.status FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id")).results.map(plain),
  bookings: (await h.exec("SELECT * FROM zoom_booking_requests")).results.map(plain),
  receipts: (await h.exec("SELECT id,action,metadata FROM audit_logs WHERE action LIKE 'ZOOM_%'")).results.map(plain),
});

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} Main Admin moves a Class from legacy Zoom Account 2 to Zoom Account 2: one verified meeting, old meeting retained, history unchanged`, async t => {
  const h = await legacyAccount2Class(t, postgres);
  const legacy = structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:6262')), legacySibling = structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:5151'));
  const sibling = await mapping(h,'qa-zoom-sibling-slot'), before = await attendance(h);
  assert.ok(before[1].some(row => row.lesson_note === 'Covered chapter 4'));

  // Inventory first: both Account 2 Weekly Schedules are listed and migratable; nothing has moved.
  const inventory = await inventoryOf(h);
  assert.deepEqual(inventory.classMeetings.map(row => [row.classSlotId, row.meetingId, row.plan]), [['qa-zoom-sibling-slot','5151','MIGRATE'],['qa-fixed-slot','6262','MIGRATE']].sort((a,b)=>a[1].localeCompare(b[1])));
  assert.equal(h.calls.length, 0);

  const saved = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'});
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.changedZoomSlotIds, ['qa-fixed-slot']);
  assert.equal((await receipt(h)).phase, 'READY');
  assert.equal(h.calls.length, 0);
  const saveState = await schedule(h);

  const synced = await sync(h, saved.body.changedZoomSlotIds);
  assert.equal(synced.status, 200, JSON.stringify(synced.body));
  assert.equal(synced.body.zoomSync, 'MATCHED');
  const created = [...h.meetings.keys()].filter(key => key.startsWith('ZOOM_ACCOUNT_4:'));
  assert.equal(created.length, 1);
  const meetingId = created[0].split(':')[1];
  assert.deepEqual(h.calls.filter(call => call.method==='POST').map(call => call.account), ['ZOOM_ACCOUNT_4']);
  // The new meeting was read back through Account 4 before the mapping moved.
  assert.ok(h.calls.some(call => call.account==='ZOOM_ACCOUNT_4' && call.method==='GET' && call.path===`/v2/meetings/${meetingId}`));
  assert.deepEqual(synced.body.zoomMigrations.map(row => [row.status,row.fromAccount,row.fromMeetingId,row.toAccount,row.meetingId,row.oldMeetingRetained]), [['COMMITTED','ZOOM_ACCOUNT_2','6262','ZOOM_ACCOUNT_4',meetingId,true]]);
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_4',zoom_meeting_id:meetingId,zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});
  assert.deepEqual(await pointer(h), {provider_account_key:'ZOOM_ACCOUNT_4',external_resource_id:meetingId,status:'ACTIVE'});
  const done = await receipt(h);
  assert.equal(done.phase, 'COMMITTED'); assert.equal(done.oldMeetingRetained, true); assert.equal(done.fromHostId, 'qa-host');

  // Old meetings are never deleted, cancelled or PATCHed; the other Account 2 slot is untouched.
  assert.deepEqual(legacyWrites(h), []);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_2:6262'), legacy);
  assert.deepEqual(h.meetings.get('ZOOM_ACCOUNT_2:5151'), legacySibling);
  assert.deepEqual(await mapping(h,'qa-zoom-sibling-slot'), sibling);
  // Attendance, Lesson Notes, Calendar links, lessons and stable Weekly Slot IDs are unchanged by the migration.
  assert.deepEqual(await attendance(h), before);
  assert.deepEqual(await schedule(h), saveState);

  // Retry, a repeated sync and a repeated save reuse the same meeting: no duplicate on Account 4.
  for (const response of [await retry(h), await sync(h, ['qa-fixed-slot']), await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'})]) assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal([...h.meetings.keys()].filter(key => key.startsWith('ZOOM_ACCOUNT_4:')).length, 1);
  assert.equal(h.calls.filter(call => call.method==='POST').length, 1);
  assert.deepEqual(legacyWrites(h), []);

  // After the move, the inventory shows only the remaining Account 2 slot and the committed receipt.
  const after = await inventoryOf(h);
  assert.deepEqual(after.classMeetings.map(row => [row.classSlotId, row.plan]), [['qa-zoom-sibling-slot','MIGRATE']]);
  assert.equal(after.summary.committedMigrationsFromSource, 1);
  assert.equal(after.summary.openMigrations, 0);
});

test('a lost POST response on Account 4 is recovered by Retry without a second meeting', async t => {
  const h = await legacyAccount2Class(t, false);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'})).status, 200);
  h.loseResponse('POST');
  const lost = await sync(h, ['qa-fixed-slot']);
  assert.notEqual(lost.body.zoomSync, 'MATCHED');
  assert.equal((await receipt(h)).phase, 'CREATING');
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_2');
  const recovered = await retry(h);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal([...h.meetings.keys()].filter(key => key.startsWith('ZOOM_ACCOUNT_4:')).length, 1);
  assert.equal(h.calls.filter(call => call.method==='POST').length, 1);
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_4');
  assert.deepEqual(legacyWrites(h), []);
});

test('a failed Account 4 read-back keeps the legacy Account 2 mapping and creates nothing more on retry', async t => {
  const h = await legacyAccount2Class(t, false);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'})).status, 200);
  h.fail(call => call.account==='ZOOM_ACCOUNT_4' && call.method==='GET' && /^\/v2\/meetings\/\d+$/.test(call.path));
  const failed = await sync(h, ['qa-fixed-slot']);
  assert.notEqual(failed.body.zoomSync, 'MATCHED');
  assert.deepEqual(await mapping(h), {provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'6262',zoom_host_id:'qa-host',class_slot_id:'qa-fixed-slot',disposition:'LINKED'});
  h.fail(null);
  assert.equal((await retry(h)).status, 200);
  assert.equal([...h.meetings.keys()].filter(key => key.startsWith('ZOOM_ACCOUNT_4:')).length, 1);
  assert.equal((await mapping(h)).provider_account_key, 'ZOOM_ACCOUNT_4');
  assert.ok(h.meetings.has('ZOOM_ACCOUNT_2:6262'));
});

// Issue #373: Class authorization decides who may change the Zoom account.
test('an assigned Teacher may request a legacy Account 2 -> Account 4 move; an unassigned Teacher is refused', async t => {
  const h = await legacyAccount2Class(t, false);
  const before = await pointer(h);
  const denied = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'}, 'qa-outsider');
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /Class not found or access denied/);
  assert.deepEqual(await pointer(h), before);
  assert.equal(await receipt(h), null);
  const saved = await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'}, 'ngck');
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const requested = await receipt(h);
  assert.equal(requested.phase, 'READY'); assert.equal(requested.toAccount, 'ZOOM_ACCOUNT_4'); assert.equal(requested.requestedBy, 'qa-ngck');
  // The save never contacts Zoom; the provider work runs in the sync step.
  assert.equal(h.calls.length, 0);
});

test('#356 recovery: a 2 -> 4 Class with a stale VERIFIED receipt is repaired by Retry with read-backs only; a host mismatch fails closed', async t => {
  const h = await legacyAccount2Class(t, false);
  assert.equal((await edit(h, {'qa-fixed-slot':'ZOOM_ACCOUNT_4'})).status, 200);
  assert.equal((await sync(h, ['qa-fixed-slot'])).status, 200);
  const committed = await receipt(h);
  const stale = {...committed, phase: 'VERIFIED'}; delete stale.committedAt; delete stale.committedBy; delete stale.oldMeetingRetained;
  await h.exec('UPDATE audit_logs SET metadata=? WHERE id=?', [JSON.stringify(stale), migrationId]);
  await h.exec("UPDATE class_slot_provider_mappings SET status='DISABLED' WHERE slot_id='qa-fixed-slot'");

  // Host mismatch on the new account: nothing is repaired or rewritten.
  const created = h.meetings.get(`ZOOM_ACCOUNT_4:${committed.meetingId}`);
  created.host_id = 'someone-else';
  h.calls.length = 0;
  const refused = await retry(h);
  assert.equal(refused.status, 502);
  assert.match(refused.body.error, /host/);
  assert.deepEqual(h.calls.filter(call => call.method!=='GET'), []);
  assert.equal((await pointer(h)).status, 'DISABLED');

  created.host_id = 'qa-host';
  h.calls.length = 0;
  const repaired = await retry(h);
  assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
  assert.deepEqual(h.calls.filter(call => call.method!=='GET'), []);
  assert.deepEqual(await pointer(h), {provider_account_key:'ZOOM_ACCOUNT_4',external_resource_id:committed.meetingId,status:'ACTIVE'});
  const done = await receipt(h);
  assert.equal(done.phase, 'COMMITTED'); assert.equal(done.reconciledFromPhase, 'VERIFIED');
  assert.ok(h.meetings.has('ZOOM_ACCOUNT_2:6262'));
});

test('host-verified Account 4: exact occurrence cancellation checks the saved host and leaves the same meeting ID on Accounts 1 and 2 alone', async t => {
  const h = await zoomRepairFixture(t);
  const fourth = structuredClone(h.meetings.get('ZOOM_ACCOUNT_2:5151'));
  fourth.host_id = 'unexpected-host';
  h.meetings.set('ZOOM_ACCOUNT_4:5151', fourth);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_4' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_4' WHERE class_slot_id='qa-zoom-sibling-slot'");
  const others = [1, 2].map(account => structuredClone(h.meetings.get(`ZOOM_ACCOUNT_${account}:5151`)));
  const cancel = () => h.sync.removeZoomClassOccurrence('qa-fixed', h.date, '12:00', 'qa-zoom-sibling-slot');
  assert.equal((await cancel()).status, 'FAILED');
  assert.deepEqual(h.calls.map(call => [call.account, call.method]), [['ZOOM_ACCOUNT_4', 'GET']]);
  fourth.host_id = 'qa-host';
  h.calls.length = 0;
  assert.equal((await cancel()).status, 'REMOVED');
  assert.deepEqual(h.calls.map(call => [call.account, call.method, call.query]), [
    ['ZOOM_ACCOUNT_4', 'GET', ''],
    ['ZOOM_ACCOUNT_4', 'DELETE', '?occurrence_id=ZOOM_ACCOUNT_2-occ'],
  ]);
  assert.deepEqual([1, 2].map(account => h.meetings.get(`ZOOM_ACCOUNT_${account}:5151`)), others);
});
