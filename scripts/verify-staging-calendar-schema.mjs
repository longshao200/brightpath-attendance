import pg from 'pg';
import { loadMigrationPlan, verifyCalendarMigrationState, safeMigrationDiagnostic } from './migrate-postgres-staging.mjs';
import { workerDatabaseIdentity } from './inspect-staging-migration-state.mjs';

export async function verifyStagingCalendarSchema(client, plan) {
  await client.query('BEGIN TRANSACTION READ ONLY');
  try {
    const { rows } = await client.query('SELECT hash FROM drizzle.__drizzle_migrations');
    await verifyCalendarMigrationState(client, plan, rows, { requireApplied: true });
  } finally {
    await client.query('ROLLBACK');
  }
}

export function identityFailureReason(identity) {
  if (!identity.checked) return `Reason: ${identity.reason ?? 'identity check did not run'}.`;
  if (!identity.deployedBindingMatchesConfig) return 'Reason: deployed Worker HYPERDRIVE binding id differs from wrangler.staging.jsonc.';
  return 'Reason: STAGING_DATABASE_URL does not match the Hyperdrive origin host/port/database/user.';
}

async function main() {
  const connectionString = process.env.STAGING_DATABASE_URL;
  if (!connectionString) throw new Error('STAGING_DATABASE_URL is required for the read-only deployment schema gate. No migration was run.');
  const identity = await workerDatabaseIdentity(connectionString);
  if (!identity.checked || !identity.deployedBindingMatchesConfig || !identity.migrationAndWorkerDatabaseMatch) throw new Error(`Cannot confirm schema-check database matches the configured/deployed Worker Hyperdrive origin. ${identityFailureReason(identity)} Verify read credentials and staging binding identity before deployment.`);
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10000, query_timeout: 30000 });
  try {
    await client.connect();
    await verifyStagingCalendarSchema(client, await loadMigrationPlan());
    console.log('Calendar booking/recipient schema and journal verified (read-only).');
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await main(); }
  catch (error) { console.error('staging_schema_gate_failed', safeMigrationDiagnostic(error)); process.exitCode = 1; }
}
