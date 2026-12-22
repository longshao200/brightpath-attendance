import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile, readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {compile} from './support/route-runtime.mjs';

// Staging report 2026-12-22: Main Admin cancelled a recurring Zoom Extra (Soft Cancel keeps its booking BOOKED),
// then could not approve a Teacher's new Extra request for the same time:
// "The Class Zoom account already has a booking at that time."
const read = p => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const {translateSqlForPostgres, normalizePostgresRow} = compile(strip(await read('lib/postgres-d1-adapter.ts')), {types: {setTypeParser() {}}}, 'return {translateSqlForPostgres,normalizePostgresRow};');
const migrations = async directory => Promise.all((await readdir(new URL(`../${directory}/`, import.meta.url))).filter(p => p.endsWith('.sql')).sort().map(p => read(`${directory}/${p}`)));
const lifecycleSource = strip(await read('lib/zoom-lifecycle-v3.ts'));

const seed = `
  INSERT INTO teachers(id,english_name,email,status) VALUES('trial','Trial Class','trial@example.test','ACTIVE');
  INSERT INTO classes(id,name,subject,weekly_day,start_date,start_time,end_time,platform_type,status) VALUES('ba2','BA2','Math',3,'2026-12-01','13:30','15:30','ZOOM','ACTIVE');
  INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,platform_type,status) VALUES('ba2-wed','ba2',3,'2026-12-01','13:30','15:30','ZOOM','ACTIVE');
  INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status) VALUES('ba2-wed-zoom','ba2-wed','ZOOM','ZOOM_ACCOUNT_1','900','ACTIVE');
  INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition) VALUES('ZOOM_ACCOUNT_1','900','ba2','ba2-wed','host','LINKED');
  INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,platform_type) VALUES('old-extra','ba2','ba2-wed','trial','EXTRA','CANCELLED','2026-12-22','21:30','22:30','ZOOM');
  INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,provider_status,provider_account_key,provider_meeting_id,provider_meeting_kind,approved_lesson_id)
    VALUES('old-booking','ba2','trial','EXTRA','2026-12-22','21:30','22:30','BOOKED','BOOKED','ZOOM_ACCOUNT_1','900','RECURRING','old-extra');
  INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,status,provider_status,provider_meeting_kind)
    VALUES('new-booking','ba2','trial','EXTRA','2026-12-22','21:30','22:30','PENDING','DISABLED','RECURRING');
`;

async function fixture(t, postgres) {
  let run;
  if (postgres) {
    // The production schema: every drizzle-postgres migration, real DATE/TIME columns.
    const pg = new PGlite();
    t.after(() => pg.close());
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    for (const migration of await migrations('drizzle-postgres')) await pg.exec(migration);
    await pg.exec('SET search_path TO brightpath, public');
    run = async (sql, values = []) => {
      const result = await pg.query(translateSqlForPostgres(sql), values);
      return {results: result.rows.map(normalizePostgresRow), meta: {changes: result.affectedRows ?? 0}};
    };
  } else {
    const sqlite = new DatabaseSync(':memory:');
    t.after(() => sqlite.close());
    for (const migration of await migrations('drizzle')) sqlite.exec(migration);
    // The SQLite migrations have no Class-level platform; production Postgres does.
    sqlite.exec("ALTER TABLE classes ADD COLUMN platform_type TEXT DEFAULT 'OTHER'");
    run = async (sql, values = []) => {
      const statement = sqlite.prepare(sql);
      if (statement.columns().length) return {results: statement.all(...values), meta: {changes: 0}};
      return {results: [], meta: {changes: Number(statement.run(...values).changes)}};
    };
  }
  for (const statement of seed.split(';').map(sql => sql.trim()).filter(Boolean)) await run(statement);
  const db = {
    prepare(sql) {
      let values = [];
      return {
        bind(...v) { values = v.map(value => value === undefined ? null : value); return this; },
        all: () => run(sql, values), run: () => run(sql, values),
        first: async () => (await run(sql, values)).results[0] ?? null,
      };
    },
  };
  const {zoomV3ExtraTimeBusy} = compile(lifecycleSource, {getDb: () => db}, 'return {zoomV3ExtraTimeBusy};');
  const booking = async id => db.prepare('SELECT * FROM zoom_booking_requests WHERE id=?').bind(id).first();
  return {exec: sql => run(sql), busy: async id => zoomV3ExtraTimeBusy(db, await booking(id), 'ZOOM_ACCOUNT_1')};
}

for (const postgres of [false, true]) {
  const engine = postgres ? 'Postgres' : 'SQLite';

  test(`${engine}: a Soft Cancelled Extra no longer blocks a new Extra request for the same Zoom time`, async t => {
    const h = await fixture(t, postgres);
    assert.equal(await h.busy('new-booking'), false);
  });

  test(`${engine}: an active Extra still blocks the same Zoom time`, async t => {
    const h = await fixture(t, postgres);
    await h.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='old-extra'");
    assert.equal(await h.busy('new-booking'), true);
  });

  test(`${engine}: once the new Extra is approved, restoring the cancelled Extra is still blocked`, async t => {
    const h = await fixture(t, postgres);
    await h.exec(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,platform_type)
      VALUES('new-extra','ba2','ba2-wed','trial','EXTRA','ACTIVE','2026-12-22','21:30','22:30','ZOOM')`);
    await h.exec("UPDATE zoom_booking_requests SET status='BOOKED',provider_account_key='ZOOM_ACCOUNT_1',approved_lesson_id='new-extra' WHERE id='new-booking'");
    assert.equal(await h.busy('old-booking'), true);
  });
}
