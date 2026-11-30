import pg from "pg";
import { zoomAccountInventory } from "../lib/zoom-account-inventory.mjs";
import { isZoomProviderAccountKey } from "../lib/zoom-provider-accounts.mjs";

/**
 * Read-only inventory of Classes, Weekly Schedule pointers, Bookings and Zoom
 * receipts that still reference one Zoom account (default: legacy Zoom
 * Account 2 -> new Zoom Account 2 / ZOOM_ACCOUNT_4). Run it before any Class
 * migration. It opens a READ ONLY transaction, always rolls back, makes no
 * Zoom call and prints no credential, host ID or connection detail.
 */
const SOURCE_ACCOUNT = "ZOOM_ACCOUNT_2";
const TARGET_ACCOUNT = "ZOOM_ACCOUNT_4";

const malaysiaToday = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export async function inventoryStagingZoomAccountMigration({
  connectionString = process.env.STAGING_DATABASE_URL,
  sourceAccount = process.env.ZOOM_INVENTORY_SOURCE_ACCOUNT || SOURCE_ACCOUNT,
  targetAccount = process.env.ZOOM_INVENTORY_TARGET_ACCOUNT || TARGET_ACCOUNT,
  today = malaysiaToday(),
  createClient = (config) => new pg.Client(config),
} = {}) {
  if (!connectionString) throw new Error("staging_database_connection_unavailable");
  if (!isZoomProviderAccountKey(sourceAccount) || !isZoomProviderAccountKey(targetAccount) || sourceAccount === targetAccount) throw new Error("zoom_inventory_accounts_invalid");
  const client = createClient({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 30_000 });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const [mappings, slotPointers, bookings, receipts] = await Promise.all([
      client.query(`SELECT provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,disposition,reconciliation_state FROM brightpath.zoom_class_mappings WHERE provider_account_key=$1 ORDER BY class_id,zoom_meeting_id`, [sourceAccount]),
      client.query(`SELECT pm.slot_id,ws.class_id,pm.provider,pm.provider_account_key,pm.external_resource_id,pm.status FROM brightpath.class_slot_provider_mappings pm JOIN brightpath.class_weekly_slots ws ON ws.id=pm.slot_id WHERE pm.provider='ZOOM' AND (pm.provider_account_key=$1 OR ws.class_id IN (SELECT class_id FROM brightpath.zoom_class_mappings WHERE provider_account_key=$1)) ORDER BY pm.slot_id`, [sourceAccount]),
      client.query(`SELECT id,class_id,lesson_type,lesson_date::text AS lesson_date,status,provider_status,provider_account_key,provider_meeting_id,provider_meeting_kind FROM brightpath.zoom_booking_requests WHERE provider_account_key=$1 ORDER BY lesson_date,id`, [sourceAccount]),
      client.query(`SELECT id,action,metadata FROM brightpath.audit_logs WHERE action LIKE 'ZOOM\\_%' AND metadata LIKE $1 ORDER BY id`, [`%"${sourceAccount}"%`]),
    ]);
    const classIds = [...new Set([...mappings.rows, ...slotPointers.rows, ...bookings.rows].map((row) => row.class_id).filter(Boolean))];
    const classes = classIds.length ? await client.query(`SELECT id,name,status FROM brightpath.classes WHERE id = ANY($1::text[]) ORDER BY id`, [classIds]) : { rows: [] };
    await client.query("ROLLBACK");
    return zoomAccountInventory({ sourceAccount, targetAccount, today, classes: classes.rows, mappings: mappings.rows, slotPointers: slotPointers.rows, bookings: bookings.rows, receipts: receipts.rows });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  try {
    console.log(JSON.stringify(await inventoryStagingZoomAccountMigration(), null, 2));
  } catch (error) {
    console.error("staging_zoom_account_inventory_failed", {
      errorName: error instanceof Error ? error.name : typeof error,
      errorCode: error instanceof Error ? error.message.split(":", 1)[0] : "unknown",
    });
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
