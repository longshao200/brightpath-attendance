#!/usr/bin/env node
/**
 * Manual Staging-only provisioning. Never imported by application/build entrypoints.
 * After review and separate execution approval, load STAGING_DATABASE_URL from the
 * approved secret store (never put credentials in arguments or shell history), then:
 * ENVIRONMENT=staging BRIGHTPATH_DATABASE=postgres \
 * STAGING_SUPABASE_PROJECT_REF=xuudylagbzxigkovxdpd \
 * STAGING_DATABASE_CA_FILE="$HOME/supabase-ca/prod-ca-2021.crt" \
 * node scripts/provision-main-admin.mjs --execute
 * STAGING_DATABASE_CA_FILE must be the independently verified Supabase Root 2021 CA
 * (exact pinned SHA-256 fingerprint, see scripts/staging-database-ca.mjs). It is the only
 * trust anchor; a missing, invalid or mismatched file fails before the password prompt.
 * Optional non-secret STAGING_MAIN_ADMIN_USERNAME selects a unique login username;
 * unset defaults to admin (normalized ADMIN). Recovery email remains separately
 * fixed to onlinetuitionwangke@gmail.com. Conflicting identities are rejected.
 * Password and confirmation are collected with terminal echo disabled. Passwords
 * require at least 6 characters; common weak passwords and repeated patterns fail.
 * No uppercase/lowercase/number/symbol combination is required.
 * An exact repeat preserves the existing password and every session. No email is sent.
 * If commit acknowledgement fails, outcome is UNCONFIRMED: inspect/rerun, never reset.
 */
import { randomUUID } from "node:crypto";
import { emitKeypressEvents } from "node:readline";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { hashPassword, verifyPassword } from "../lib/password-security.mjs";
import { loadStagingCaFile, STAGING_CA_ERROR_CODES } from "./staging-database-ca.mjs";

export const STAGING_PROJECT = "xuudylagbzxigkovxdpd";
export const ADMIN_USERNAME = "admin";
export const ADMIN_RECOVERY_EMAIL = "onlinetuitionwangke@gmail.com";

export class ProvisioningError extends Error {
  constructor(code) { super(code); this.name = "ProvisioningError"; }
}
const reject = (code) => { throw new ProvisioningError(code); };

// Same rules as lib/server-auth.ts: normalizeUsername. Parity is tested against
// that real function; importing the Worker module here would load cloudflare:workers.
export const normalizeProvisioningUsername = (value) => value.trim().replace(/\s+/g, " ").toUpperCase();

export function validateProvisioningUsername(value = ADMIN_USERNAME) {
  if (typeof value !== "string") reject("ACCOUNT_INPUT_REJECTED");
  const username = value.trim();
  if (!normalizeProvisioningUsername(username) || username.length > 320 || /[\u0000-\u001f\u007f]/.test(username)) reject("ACCOUNT_INPUT_REJECTED");
  return username;
}

// Staging target guard (environment, project, URL shape). Performs no file or network access.
export function validateStagingTarget(environment) {
  if (environment.ENVIRONMENT !== "staging" || environment.BRIGHTPATH_DATABASE !== "postgres"
      || environment.STAGING_SUPABASE_PROJECT_REF !== STAGING_PROJECT
      || environment.NODE_TLS_REJECT_UNAUTHORIZED === "0") reject("STAGING_CONFIGURATION_REJECTED");
  let url;
  try { url = new URL(environment.STAGING_DATABASE_URL); } catch { reject("STAGING_CONNECTION_REJECTED"); }
  let username, password;
  try { username = decodeURIComponent(url.username); password = decodeURIComponent(url.password); }
  catch { reject("STAGING_CONNECTION_REJECTED"); }
  const direct = url.hostname === `db.${STAGING_PROJECT}.supabase.co` && username === "postgres";
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && username === `postgres.${STAGING_PROJECT}`;
  if (!["postgres:", "postgresql:"].includes(url.protocol) || (!direct && !pooler)
      || url.pathname !== "/postgres" || (url.port && url.port !== "5432") || !password || url.hash
      || [...url.searchParams].some(([key, value]) => key !== "sslmode" || value !== "verify-full")) reject("STAGING_CONNECTION_REJECTED");
  return { host: url.hostname, user: username, password };
}

export function stagingConnectionOptions(environment, { loadCa = loadStagingCaFile } = {}) {
  const { host, user, password } = validateStagingTarget(environment);
  let ca;
  try { ca = loadCa(environment.STAGING_DATABASE_CA_FILE); }
  catch (error) { reject(STAGING_CA_ERROR_CODES.includes(error?.code) ? error.code : "STAGING_CA_FILE_INVALID"); }
  // Explicit fields prevent PG* environment defaults or URL options weakening TLS. The verified
  // Supabase root is the only trust anchor; certificate and hostname verification stay enforced.
  return { host, port: 5432, user, password, database: "postgres",
    ssl: { rejectUnauthorized: true, servername: host, minVersion: "TLSv1.2", ca }, connectionTimeoutMillis: 10_000,
    application_name: "brightpath-manual-main-admin-provisioning" };
}

// A small local denylist, not a breach lookup or a strength guarantee. Normalize
// case/simple substitutions and punctuation only for this comparison; hash as-is.
const commonWeakPasswords = new Set([
  "123456", "1234567", "12345678", "123456789", "1234567890", "654321",
  "password", "password1", "password12", "password123", "passw0rd", "passw0rd123",
  "qwerty", "qwerty123", "qwertyuiop", "asdfgh", "zxcvbn", "qazwsx", "1q2w3e4r",
  "abcdef", "abcdefg", "abcdefgh", "abc123", "admin", "admin1", "admin123",
  "letmein", "welcome", "welcome1", "welcome123", "changeme", "secret", "iloveyou",
  "monkey", "dragon", "football", "login", "test123", "default",
]);

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < 6 || password.length > 1024
      || !password.trim() || /[\u0000-\u001f\u007f]/.test(password)
      || /^(.{1,3})\1+$/u.test(password)
      || commonWeakPasswords.has(password.trim().toLowerCase().replace(/@/g, "a").replace(/\$/g, "s").replace(/[^a-z0-9]/g, ""))) reject("PASSWORD_POLICY_REJECTED");
}

export function readSecret(prompt, input = process.stdin, output = process.stderr) {
  if (!input.isTTY || typeof input.setRawMode !== "function") reject("INTERACTIVE_TERMINAL_REQUIRED");
  return new Promise((resolve, rejectInput) => {
    let value = "";
    const wasRaw = Boolean(input.isRaw);
    emitKeypressEvents(input);
    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    const finish = (error) => {
      input.off("keypress", keypress);
      input.off("end", ended);
      input.off("error", failed);
      input.setRawMode(wasRaw);
      input.pause();
      output.write("\n");
      if (error) rejectInput(new ProvisioningError("PASSWORD_INPUT_CANCELLED")); else resolve(value);
      value = "";
    };
    const ended = () => finish(true);
    const failed = () => finish(true);
    function keypress(character, key) {
      if (key?.ctrl && ["c", "d"].includes(key.name)) return finish(true);
      if (key?.name === "return" || key?.name === "enter") return finish(false);
      if (key?.name === "backspace") value = [...value].slice(0, -1).join("");
      else if (character && !key?.ctrl && !key?.meta && !/[\u0000-\u001f\u007f]/.test(character)) value += character;
    }
    input.on("keypress", keypress);
    input.once("end", ended);
    input.once("error", failed);
  });
}

export async function readNewPassword(prompt = readSecret) {
  const password = await prompt("New Main Admin password (hidden): ");
  const confirmation = await prompt("Confirm password (hidden): ");
  if (password !== confirmation) reject("PASSWORD_CONFIRMATION_MISMATCH");
  validatePassword(password);
  return password;
}

async function verifyDatabase(client) {
  const { rows: [identity] } = await client.query(`SELECT current_database() AS database,
    current_user AS username, pg_is_in_recovery() AS replica,
    (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,
    to_regclass('brightpath.accounts')::text AS accounts,
    to_regclass('brightpath.teachers')::text AS teachers`);
  if (identity?.database !== "postgres" || identity.username !== "postgres" || identity.replica !== false
      || identity.tls !== true || identity.accounts !== "brightpath.accounts" || identity.teachers !== "brightpath.teachers") reject("STAGING_DATABASE_IDENTITY_REJECTED");
  const { rows: [schema] } = await client.query(`SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='brightpath' AND table_name='accounts'
      AND column_name IN ('id','username','username_normalized','password_hash','password_salt','role','status','teacher_id','recovery_email','session_version','created_at','updated_at')) AS columns,
    EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
      WHERE i.indrelid='brightpath.accounts'::regclass AND i.indisunique AND i.indisvalid AND i.indisready
      AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=1 AND a.attname='username_normalized') AS unique_username,
    EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='brightpath.accounts'::regclass AND NOT tgisinternal AND tgenabled<>'D') AS custom_triggers`);
  if (schema?.columns !== 12 || schema.unique_username !== true || schema.custom_triggers !== false) reject("STAGING_ACCOUNT_SCHEMA_REJECTED");
}

const metadataColumns = "id, username, username_normalized, role, status, teacher_id, recovery_email, session_version";
function matchesAccount(row, username, normalized, recoveryEmail) {
  return row?.username === username && row.username_normalized === normalized && row.role === "MAIN_ADMIN"
    && row.status === "ACTIVE" && row.teacher_id === null && row.recovery_email === recoveryEmail
    && Number.isInteger(row.session_version) && row.session_version >= 1;
}

export async function provisionMainAdmin(client, { environment, password, username = ADMIN_USERNAME, recoveryEmail = ADMIN_RECOVERY_EMAIL }) {
  validateStagingTarget(environment);
  username = validateProvisioningUsername(username);
  if (typeof recoveryEmail !== "string") reject("ACCOUNT_INPUT_REJECTED");
  recoveryEmail = recoveryEmail.trim().toLowerCase();
  const normalized = normalizeProvisioningUsername(username);
  if (!/^\S+@\S+\.\S+$/.test(recoveryEmail) || recoveryEmail.length > 320) reject("ACCOUNT_INPUT_REJECTED");
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    await client.query("SET LOCAL search_path TO pg_catalog");
    await client.query("SET LOCAL lock_timeout TO '5s'");
    await client.query("SET LOCAL statement_timeout TO '15s'");
    // Unlike an advisory lock, this also fences ordinary Teacher activation/email
    // edits and first-admin bootstrap. Reads remain available; writers briefly wait. READ COMMITTED
    // makes the following collision checks see commits made while we waited.
    await client.query("LOCK TABLE brightpath.accounts, brightpath.teachers IN SHARE ROW EXCLUSIVE MODE");
    await verifyDatabase(client);
    const { rows: originals } = await client.query("SELECT id, password_hash, password_salt FROM brightpath.accounts WHERE username_normalized='HO SHAOLONG' AND role='MAIN_ADMIN' AND status='ACTIVE' AND teacher_id IS NULL");
    if (originals.length !== 1) reject("ORIGINAL_MAIN_ADMIN_NOT_VERIFIED");
    const { rows: collisions } = await client.query(`SELECT ${metadataColumns} FROM brightpath.accounts
      WHERE username_normalized=$1 OR LOWER(TRIM(recovery_email))=$2`, [normalized, recoveryEmail]);
    const { rows: teachers } = await client.query("SELECT id FROM brightpath.teachers WHERE LOWER(TRIM(email))=$1", [recoveryEmail]);
    if (teachers.length) reject("TEACHER_EMAIL_COLLISION");
    if (collisions.length === 1 && matchesAccount(collisions[0], username, normalized, recoveryEmail)) {
      await client.query("COMMIT");
      return evidence("ALREADY_EXISTS", collisions[0]);
    }
    if (collisions.some(row => row.username_normalized === normalized)) reject("ACCOUNT_USERNAME_COLLISION");
    if (collisions.length) reject("ACCOUNT_RECOVERY_EMAIL_COLLISION");
    validatePassword(password);
    if (await verifyPassword(password, originals[0].password_salt, originals[0].password_hash)) reject("PASSWORD_MUST_DIFFER_FROM_ORIGINAL_ADMIN");
    const secured = await hashPassword(password);
    const accountId = randomUUID();
    await client.query(`INSERT INTO brightpath.accounts
      (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, recovery_email, session_version)
      VALUES ($1,$2,$3,$4,$5,'MAIN_ADMIN','ACTIVE',NULL,$6,1)`,
    [accountId, username, normalized, secured.hash, secured.salt, recoveryEmail]);
    const { rows: [created] } = await client.query(`SELECT ${metadataColumns} FROM brightpath.accounts WHERE id=$1`, [accountId]);
    if (!matchesAccount(created, username, normalized, recoveryEmail) || created.session_version !== 1 || created.id === originals[0].id) reject("CREATED_IDENTITY_VERIFICATION_FAILED");
    await client.query("COMMIT");
    return evidence("ACCOUNT_CREATED", created);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function evidence(outcome, account) {
  return { outcome, environment: "staging", project: STAGING_PROJECT, schema: "brightpath",
    accountId: account.id, username: account.username, role: account.role, status: account.status,
    teacherId: account.teacher_id, recoveryEmail: account.recovery_email,
    sessionVersion: account.session_version, recordedAt: new Date().toISOString() };
}

// Only fixed error codes are printed. Raw driver errors can contain credential
// values, SQL parameters, connection strings and hashes, so never echo them.
export function safeProvisioningError(error) {
  return error instanceof ProvisioningError ? error.message : "PROVISIONING_FAILED_OR_UNCONFIRMED";
}

export async function main(args = process.argv.slice(2), environment = process.env, { loadCa = loadStagingCaFile } = {}) {
  if (args.length !== 1 || args[0] !== "--execute") reject("EXPLICIT_EXECUTE_COMMAND_REQUIRED");
  const options = stagingConnectionOptions(environment, { loadCa });
  const username = validateProvisioningUsername(environment.STAGING_MAIN_ADMIN_USERNAME);
  let password = await readNewPassword();
  const client = new Client(options);
  try {
    await client.connect();
    const result = await provisionMainAdmin(client, { environment, password, username });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    password = "";
    await client.end().catch(() => undefined);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(error => {
    process.stderr.write(`${safeProvisioningError(error)}\n`);
    process.exitCode = 1;
  });
}
