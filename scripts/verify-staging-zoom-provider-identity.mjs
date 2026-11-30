import { readFile } from "node:fs/promises";
import pg from "pg";

const VALID_KEYS = ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2", "ZOOM_ACCOUNT_3", "ZOOM_ACCOUNT_4"];
const REQUIRED_SECRET_BINDINGS = [
  "ZOOM_ACCOUNT_ID",
  "ZOOM_CLIENT_ID",
  "ZOOM_CLIENT_SECRET",
  "ZOOM_ACCOUNT_2_ACCOUNT_ID",
  "ZOOM_ACCOUNT_2_CLIENT_ID",
  "ZOOM_ACCOUNT_2_CLIENT_SECRET",
  "ZOOM_ACCOUNT_3_ACCOUNT_ID",
  "ZOOM_ACCOUNT_3_CLIENT_ID",
  "ZOOM_ACCOUNT_3_CLIENT_SECRET",
  "ZOOM_ACCOUNT_4_ACCOUNT_ID",
  "ZOOM_ACCOUNT_4_CLIENT_ID",
  "ZOOM_ACCOUNT_4_CLIENT_SECRET",
];

const scalar = (result, key) => Number(result.rows[0]?.[key] ?? 0);

async function verifyRemoteSecretBindings(accountId, apiToken) {
  if (!accountId || !apiToken) return { checked: false, reason: "Cloudflare read credentials unavailable" };
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/brightpath-attendance-staging/secrets`, {
    headers: { authorization: `Bearer ${apiToken}` },
  });
  if (!response.ok) throw new Error(`cloudflare_binding_inspection_failed:${response.status}`);
  const payload = await response.json();
  const bindings = Array.isArray(payload?.result) ? payload.result : [];
  const secretNames = new Set(bindings.filter((binding) => binding?.type === "secret_text").map((binding) => binding.name));
  return {
    checked: true,
    account1BindingsPresent: REQUIRED_SECRET_BINDINGS.slice(0, 3).every((name) => secretNames.has(name)),
    account2BindingsPresent: REQUIRED_SECRET_BINDINGS.slice(3, 6).every((name) => secretNames.has(name)),
    account3BindingsPresent: REQUIRED_SECRET_BINDINGS.slice(6, 9).every((name) => secretNames.has(name)),
    account4BindingsPresent: REQUIRED_SECRET_BINDINGS.slice(9).every((name) => secretNames.has(name)),
  };
}

export async function verifyStagingZoomProviderIdentity({
  connectionString = process.env.STAGING_DATABASE_URL,
  accountId = process.env.CLOUDFLARE_ACCOUNT_ID,
  apiToken = process.env.CLOUDFLARE_API_TOKEN,
} = {}) {
  if (!connectionString) throw new Error("staging_database_connection_unavailable");
  const config = JSON.parse(await readFile(new URL("../wrangler.staging.jsonc", import.meta.url), "utf8"));
  const declaredSecrets = new Set(config.secrets?.required ?? []);
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 30_000 });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const [columns, primaryKey, indexes, mappingCounts, invalidMappings, duplicateIdentities, duplicateClasses, bookingCounts] = await Promise.all([
      client.query(`SELECT table_name,column_name,is_nullable FROM information_schema.columns WHERE table_schema='brightpath' AND table_name IN ('zoom_class_mappings','zoom_booking_requests') AND column_name='provider_account_key' ORDER BY table_name`),
      client.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='brightpath.zoom_class_mappings'::regclass AND contype='p'`),
      client.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='brightpath' AND tablename='zoom_class_mappings' ORDER BY indexname`),
      client.query(`SELECT COUNT(*)::bigint AS total, COUNT(*) FILTER (WHERE provider_account_key='ZOOM_ACCOUNT_1')::bigint AS account_1, COUNT(*) FILTER (WHERE provider_account_key='ZOOM_ACCOUNT_2')::bigint AS account_2, COUNT(*) FILTER (WHERE provider_account_key='ZOOM_ACCOUNT_3')::bigint AS account_3, COUNT(*) FILTER (WHERE provider_account_key='ZOOM_ACCOUNT_4')::bigint AS account_4 FROM brightpath.zoom_class_mappings`),
      client.query(`SELECT COUNT(*)::bigint AS count FROM brightpath.zoom_class_mappings WHERE provider_account_key IS NULL OR provider_account_key <> ALL($1::text[])`, [VALID_KEYS]),
      client.query(`SELECT COUNT(*)::bigint AS count FROM (SELECT provider_account_key,zoom_meeting_id FROM brightpath.zoom_class_mappings GROUP BY provider_account_key,zoom_meeting_id HAVING COUNT(*)>1) duplicates`),
      client.query(`SELECT COUNT(*)::bigint AS count FROM (SELECT class_id FROM brightpath.zoom_class_mappings WHERE disposition='LINKED' GROUP BY class_id HAVING COUNT(*)>1) duplicates`),
      client.query(`SELECT COUNT(*)::bigint AS total, COUNT(*) FILTER (WHERE provider_account_key IS NULL)::bigint AS unassigned, COUNT(*) FILTER (WHERE provider_account_key IS NOT NULL AND provider_account_key <> ALL($1::text[]))::bigint AS invalid FROM brightpath.zoom_booking_requests`, [VALID_KEYS]),
    ]);
    const mappingColumn = columns.rows.find((row) => row.table_name === "zoom_class_mappings");
    const bookingColumn = columns.rows.find((row) => row.table_name === "zoom_booking_requests");
    const primaryDefinition = String(primaryKey.rows[0]?.definition ?? "");
    const linkedClassUnique = indexes.rows.some((row) => String(row.indexdef).includes("UNIQUE") && String(row.indexdef).includes("(class_id)") && String(row.indexdef).includes("disposition = 'LINKED'"));
    const remoteSecrets = await verifyRemoteSecretBindings(accountId, apiToken);
    const result = {
      schema: {
        mappingAccountColumnExists: Boolean(mappingColumn),
        mappingAccountColumnNullable: mappingColumn?.is_nullable === "YES",
        compositeProviderPrimaryKey: /PRIMARY KEY \(provider_account_key, zoom_meeting_id\)/.test(primaryDefinition),
        linkedClassUnique,
        bookingAccountColumnExists: Boolean(bookingColumn),
        bookingAccountColumnNullable: bookingColumn?.is_nullable === "YES",
      },
      mappings: {
        total: scalar(mappingCounts, "total"),
        account1: scalar(mappingCounts, "account_1"),
        account2: scalar(mappingCounts, "account_2"),
        account3: scalar(mappingCounts, "account_3"),
        account4: scalar(mappingCounts, "account_4"),
        invalidOrNull: scalar(invalidMappings, "count"),
        duplicateProviderIdentities: scalar(duplicateIdentities, "count"),
        duplicateLinkedClasses: scalar(duplicateClasses, "count"),
      },
      bookings: {
        total: scalar(bookingCounts, "total"),
        unassigned: scalar(bookingCounts, "unassigned"),
        invalid: scalar(bookingCounts, "invalid"),
      },
      providerConfiguration: {
        account1BindingsDeclared: REQUIRED_SECRET_BINDINGS.slice(0, 3).every((name) => declaredSecrets.has(name)),
        account2BindingsDeclared: REQUIRED_SECRET_BINDINGS.slice(3, 6).every((name) => declaredSecrets.has(name)),
        account3BindingsDeclared: REQUIRED_SECRET_BINDINGS.slice(6, 9).every((name) => declaredSecrets.has(name)),
        account4BindingsDeclared: REQUIRED_SECRET_BINDINGS.slice(9).every((name) => declaredSecrets.has(name)),
        remote: remoteSecrets,
      },
    };
    await client.query("ROLLBACK");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  try {
    console.log(JSON.stringify(await verifyStagingZoomProviderIdentity(), null, 2));
  } catch (error) {
    console.error("staging_zoom_provider_identity_verification_failed", {
      errorName: error instanceof Error ? error.name : typeof error,
      errorCode: error instanceof Error ? error.message.split(":", 1)[0] : "unknown",
    });
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
