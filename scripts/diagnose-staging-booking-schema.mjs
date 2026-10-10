import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { loadMigrationPlan } from './migrate-postgres-staging.mjs';
import { workerDatabaseIdentity } from './inspect-staging-migration-state.mjs';
import { requireWorkerDatabaseIdentity } from './verify-staging-calendar-schema.mjs';

/** Physical capabilities and journal facts only; never log connection metadata. */
export async function diagnoseBookingSchema(client, plan) {
  await client.query('BEGIN TRANSACTION READ ONLY');
  try {
    const { rows: relations } = await client.query(`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS journal_exists,
      to_regclass('brightpath.lesson_calendar_links_recipient_unique') IS NOT NULL AS recipient_index,
      to_regclass('brightpath.lesson_calendar_links_lesson_provider_unique') IS NULL AS old_index_removed,
      to_regclass('brightpath.lesson_calendar_policy_transitions') IS NOT NULL AS transitions`);
    const { rows: columns } = await client.query(`SELECT table_name,data_type,is_nullable,column_default FROM information_schema.columns
      WHERE table_schema='brightpath' AND column_name='calendar_sync_enabled' AND table_name IN ('classes','lesson_instances','zoom_booking_requests')`);
    const facts = {};
    for (const table of ['classes','lesson_instances','zoom_booking_requests']) {
      const column = columns.find(row => row.table_name === table);
      const expectedDefault = table === 'zoom_booking_requests' ? '0' : '1';
      facts[table] = { present: Boolean(column), definitionMatches: Boolean(column && column.data_type === 'integer' && column.is_nullable === 'NO'
        && new RegExp(`^${expectedDefault}(?:::integer)?$`).test(String(column.column_default))) };
    }
    const hashes = relations[0]?.journal_exists ? (await client.query('SELECT hash FROM drizzle.__drizzle_migrations')).rows : [];
    const migrations = ['0019_calendar_recipients'].map(tag => {
      const migration = plan.find(row => row.tag === tag);
      return { tag, planPresent: Boolean(migration), recordedCount: migration ? hashes.filter(row => row.hash === migration.hash).length : 0 };
    });
    const recipientsReady = Boolean(relations[0]?.recipient_index && relations[0]?.old_index_removed && relations[0]?.transitions);
    const pending = migrations.some(row => row.recordedCount === 0);
    const legacyReady = facts.classes.definitionMatches && facts.lesson_instances.definitionMatches;
    const inconsistent = migrations.some(row => !row.planPresent || row.recordedCount > 1)
      || (migrations[0].recordedCount === 1 ? !(facts.zoom_booking_requests.present && recipientsReady) : facts.zoom_booking_requests.present || Boolean(relations[0]?.recipient_index) || Boolean(relations[0]?.transitions))
      || Object.values(facts).some(row => row.present && !row.definitionMatches);
    return { condition: !legacyReady ? 'LEGACY_BASELINE_INCOMPLETE' : !relations[0]?.journal_exists ? 'JOURNAL_UNAVAILABLE' : inconsistent ? 'SCHEMA_JOURNAL_INCONSISTENT' : pending ? 'MIGRATION_PENDING' : 'READY',
      legacyPreferences: { tag: '0006_teacher_scheduling_preferences', executableJournalMigration: false, physicalSchemaReady: legacyReady },
      journalPresent: Boolean(relations[0]?.journal_exists), columns: facts, migrations, recipientIndexPresent: Boolean(relations[0]?.recipient_index),
      oldIndexRemoved: Boolean(relations[0]?.old_index_removed), transitionsPresent: Boolean(relations[0]?.transitions) };
  } finally { await client.query('ROLLBACK'); }
}

export async function runBookingSchemaDiagnostic({ env = process.env, identityCheck = workerDatabaseIdentity, createClient = config => new pg.Client(config), planLoader = loadMigrationPlan, log = console.log } = {}) {
  if (!env.STAGING_DATABASE_URL) { const result = { condition: 'DATABASE_READ_CREDENTIALS_UNAVAILABLE' }; log('staging_booking_schema', result); return result; }
  const identity = await identityCheck(env.STAGING_DATABASE_URL, { env });
  requireWorkerDatabaseIdentity(identity, log);
  if (identity.diagnostic?.postgresSelected !== true) { const result = { condition: 'WORKER_DATABASE_ENGINE_NOT_CONFIRMED' }; log('staging_booking_schema', result); return result; }
  const client = createClient({ connectionString: env.STAGING_DATABASE_URL, connectionTimeoutMillis: 10000, query_timeout: 30000 });
  try {
    await client.connect();
    const result = await diagnoseBookingSchema(client, await planLoader());
    log('staging_booking_schema', result);
    return result;
  } finally { await client.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { if ((await runBookingSchemaDiagnostic()).condition !== 'READY') process.exitCode = 1; }
  catch { console.error('staging_booking_schema', { condition: 'READ_ONLY_DIAGNOSTIC_FAILED', detail: 'Review the preceding safe identity conditions; no migration was attempted.' }); process.exitCode = 1; }
}
