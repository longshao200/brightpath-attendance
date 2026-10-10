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

export function requireWorkerDatabaseIdentity(identity, log = console.log) {
  // Whitelist fields: never emit raw origin values, IDs, fingerprints or API errors.
  const diagnostic = { checked: identity.checked === true };
  for (const key of ['postgresSelected', 'accountIdPresent', 'apiTokenPresent', 'configuredBindingPresent', 'deployedBindingPresent', 'hostMatches', 'portMatches', 'databaseMatches', 'userMatches']) {
    if (typeof identity.diagnostic?.[key] === 'boolean') diagnostic[key] = identity.diagnostic[key];
  }
  for (const key of ['workerBindingsHttpStatus', 'hyperdriveHttpStatus']) {
    const status = identity.diagnostic?.[key];
    if (Number.isInteger(status) && status >= 100 && status <= 599) diagnostic[key] = status;
  }
  diagnostic.deployedBindingMatchesConfig = identity.deployedBindingMatchesConfig === true;
  diagnostic.migrationAndWorkerDatabaseMatch = identity.migrationAndWorkerDatabaseMatch === true;
  log('staging_schema_identity', diagnostic);
  const allowedConditions = ['CLOUDFLARE_READ_CREDENTIALS_UNAVAILABLE', 'CONFIGURED_HYPERDRIVE_BINDING_MISSING', 'CLOUDFLARE_READ_HTTP_FAILED', 'CLOUDFLARE_READ_RESPONSE_UNAVAILABLE', 'CLOUDFLARE_READ_RESULT_INVALID', 'HYPERDRIVE_ORIGIN_METADATA_UNAVAILABLE', 'DATABASE_URL_IDENTITY_INVALID'];
  const condition = !identity.checked
    ? (allowedConditions.includes(identity.failureCondition) ? identity.failureCondition : 'IDENTITY_UNCHECKED')
    : !identity.deployedBindingMatchesConfig ? 'DEPLOYED_HYPERDRIVE_BINDING_MISMATCH'
      : !identity.migrationAndWorkerDatabaseMatch ? 'DATABASE_ORIGIN_IDENTITY_MISMATCH' : null;
  if (condition) throw new Error(`Calendar schema identity gate rejected: ${condition}. No database connection or migration was attempted.`);
}

async function main() {
  const connectionString = process.env.STAGING_DATABASE_URL;
  if (!connectionString) throw new Error('STAGING_DATABASE_URL is required for the read-only deployment schema gate. No migration was run.');
  const identity = await workerDatabaseIdentity(connectionString);
  requireWorkerDatabaseIdentity(identity);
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
  catch (error) { console.error('staging_schema_gate_failed', { ...safeMigrationDiagnostic(error), operation: 'staging_calendar_schema_gate' }); process.exitCode = 1; }
}
