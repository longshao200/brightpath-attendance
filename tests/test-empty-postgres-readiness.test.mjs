import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrationPlan } from '../scripts/migrate-postgres-staging.mjs';

// Offline readiness audit only. Never connects to Supabase or seeds identities.
test('empty Test database needs legacy prerequisites omitted by the staging journal', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    const plan = await loadMigrationPlan();
    assert.equal(plan.some(item => item.tag === '0003_email_notifications_v1'), false);
    let failedTag;
    let failure;
    for (const migration of plan) {
      try { for (const statement of migration.statements) await db.exec(statement); }
      catch (error) { failedTag = migration.tag; failure = error; break; }
    }
    assert.ok(failedTag, 'Reassess documented bootstrap gap if journal becomes self-contained');
    assert.match(failure.message, /does not exist/);
    console.log(`Empty journal bootstrap blocked at ${failedTag}: ${failure.message}`);
  } finally { await db.close(); }
});

test('all retained PostgreSQL artifacts reconstruct an empty offline schema through 0031', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    const folder = new URL('../drizzle-postgres/', import.meta.url);
    const files = (await readdir(folder)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
    for (const name of files) await db.exec(await readFile(new URL(name, folder), 'utf8'));
    for (const table of ['accounts', 'class_weekly_slots', 'lesson_instances', 'zoom_booking_requests', 'email_deliveries', 'lesson_calendar_links']) {
      const result = await db.query('SELECT to_regclass($1) AS relation', [`brightpath.${table}`]);
      assert.ok(result.rows[0].relation, table);
    }
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM brightpath.accounts')).rows[0].n, 0);
  } finally { await db.close(); }
});
