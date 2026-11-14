#!/usr/bin/env node
/**
 * READ-ONLY Staging PostgreSQL connection check (manual operator tool; never imported by the app).
 *
 *   STAGING_DATABASE_CA_FILE=<reviewed prod-ca-2021.crt> node scripts/check-staging-connection-readonly.mjs --probe-only
 *   STAGING_DATABASE_CA_FILE=<reviewed prod-ca-2021.crt> node scripts/check-staging-connection-readonly.mjs --read-only
 *
 * 0. Trust anchor: STAGING_DATABASE_CA_FILE must contain exactly one currently valid X509 CA
 *    certificate whose SHA-256 fingerprint equals the pinned Supabase Root 2021 CA. It is passed as
 *    the explicit `ca` for every TLS connection (no system-root, NODE_EXTRA_CA_CERTS or
 *    trust-on-first-use fallback). Missing/invalid/mismatched files stop before any network access.
 * 1. Credential-free probe: for each allowlisted ap-southeast-1 Session Pooler host, verify the TLS
 *    certificate/hostname and ask whether the pooler knows user postgres.<staging ref>. The socket is
 *    closed as soon as the pooler asks for a password; no password is ever sent by the probe.
 *    With --probe-only the tool stops here: no prompt and no password-authenticated attempt.
 * 2. Hidden prompt (terminal echo off): paste EITHER the Session Pooler connection string OR only the
 *    database password. Nothing is read from arguments, files or shell history.
 * 3. Exactly ONE password-authenticated login attempt (BEGIN TRANSACTION READ ONLY ... ROLLBACK).
 *    There is never a retry or second password attempt. Possible URL percent-encoding problems are
 *    reported from offline analysis only; the operator decides what to correct before any rerun.
 *
 * Output: fixed codes, booleans, SQLSTATEs and non-secret routing facts only. Never passwords,
 * connection strings, digests or raw driver messages. TLS verification cannot be disabled.
 */
import { createHash, timingSafeEqual, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { STAGING_PROJECT, stagingConnectionOptions, classifyProvisioningFailure, readSecret } from "./provision-main-admin.mjs";

export const STAGING_POOLER_HOSTS = Object.freeze([
  "aws-0-ap-southeast-1.pooler.supabase.com",
  "aws-1-ap-southeast-1.pooler.supabase.com",
]);
export const POOLER_USER = `postgres.${STAGING_PROJECT}`;
const APPLICATION_NAME = "brightpath-readonly-connection-check";
const PROBE_TIMEOUT_MS = 10_000;
/**
 * SHA-256 fingerprint of "Supabase Root 2021 CA" (O=Supabase Inc; valid 2021-04-28 to 2031-04-26),
 * the root Supabase documents for verify-full on Postgres and the Session Pooler. Operators must
 * independently confirm it against the certificate downloaded from the Staging project's
 * Database Settings > SSL Configuration. A Supabase CA rotation requires a reviewed change here.
 */
export const SUPABASE_ROOT_2021_CA_SHA256 =
  "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA";
const MAX_CA_FILE_BYTES = 65_536;
const singlePemCertificate = /^\s*-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;

class CaFileError extends Error {
  constructor(code) { super(code); this.name = "CaFileError"; this.code = code; }
}

/**
 * Loads the operator-reviewed trust anchor. Follows the Test pooler pattern
 * (scripts/bootstrap-test-database.mjs) and additionally pins the expected fingerprint.
 * Errors carry fixed codes only; the path and file contents are never included.
 */
export function loadStagingCaFile(path, { expectedSha256 = SUPABASE_ROOT_2021_CA_SHA256, now = Date.now(), read = readFileSync } = {}) {
  if (typeof path !== "string" || !path) throw new CaFileError("STAGING_CA_FILE_REQUIRED");
  let pem, certificate;
  try {
    pem = read(path, "utf8");
    if (typeof pem !== "string" || Buffer.byteLength(pem) > MAX_CA_FILE_BYTES || !singlePemCertificate.test(pem)) throw new Error();
    certificate = new X509Certificate(pem);
  } catch {
    throw new CaFileError("STAGING_CA_FILE_INVALID");
  }
  if (!certificate.ca || !(Date.parse(certificate.validFrom) <= now) || !(Date.parse(certificate.validTo) > now)
      || !certificate.checkIssued(certificate) || !certificate.verify(certificate.publicKey)) {
    throw new CaFileError("STAGING_CA_FILE_INVALID");
  }
  if (certificate.fingerprint256 !== expectedSha256) throw new CaFileError("STAGING_CA_FINGERPRINT_MISMATCH");
  return pem;
}

const sqlStatePattern = /^[0-9A-Z]{5}$/;
export function sqlState(error) {
  for (let e = error, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (typeof e.code === "string" && sqlStatePattern.test(e.code)) return e.code;
  }
  return null;
}

export function tlsOptionsFor(host, ca) {
  if (typeof ca !== "string" || !ca) throw new CaFileError("STAGING_CA_FILE_REQUIRED");
  return { servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2", ca };
}

export function startupMessage(user = POOLER_USER) {
  const body = Buffer.from(`user\0${user}\0database\0postgres\0application_name\0${APPLICATION_NAME}-probe\0\0`, "utf8");
  const header = Buffer.alloc(8);
  header.writeInt32BE(body.length + 8, 0);
  header.writeInt32BE(196608, 4); // protocol 3.0
  return Buffer.concat([header, body]);
}

/** Interprets the first backend message after StartupMessage. Returns fixed codes only. */
export function interpretFirstBackendMessage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) return { result: "PROBE_INCOMPLETE_RESPONSE" };
  const type = String.fromCharCode(buffer[0]);
  if (type === "R" && buffer.length >= 9) {
    const method = buffer.readInt32BE(5);
    const names = { 3: "CLEARTEXT", 5: "MD5", 10: "SASL" };
    return { result: "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED", authMethod: names[method] ?? "OTHER" };
  }
  if (type === "E") {
    let state = null;
    for (let i = 5; i < buffer.length && buffer[i] !== 0;) {
      const field = String.fromCharCode(buffer[i]);
      const end = buffer.indexOf(0, i + 1);
      if (end < 0) break;
      if (field === "C") state = buffer.toString("utf8", i + 1, end);
      i = end + 1;
    }
    state = state && sqlStatePattern.test(state) ? state : null;
    return { result: "POOLER_REJECTED_BEFORE_PASSWORD", sqlState: state };
  }
  return { result: "PROBE_UNEXPECTED_RESPONSE" };
}

const certificateCode = (error) => typeof error?.code === "string"
  && (/^(CERT_|ERR_TLS_CERT_)/.test(error.code) || /SELF_SIGNED|UNABLE_TO_(GET|VERIFY)/.test(error.code));

/** Credential-free: TLS-verified SSLRequest + StartupMessage, then disconnect. */
export function probePoolerHost(host, { ca, connect = net.connect, secure = tls.connect, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (!STAGING_POOLER_HOSTS.includes(host)) return Promise.resolve({ host, result: "HOST_NOT_ALLOWLISTED" });
  let tlsOptions;
  try { tlsOptions = tlsOptionsFor(host, ca); } catch (error) { return Promise.resolve({ host, result: error.code }); }
  return new Promise((resolve) => {
    let settled = false, socket, tlsSocket, chunks = [];
    const done = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket?.destroy();
      socket?.destroy();
      resolve({ host, ...outcome });
    };
    const timer = setTimeout(() => done({ result: "PROBE_TIMEOUT" }), timeoutMs);
    socket = connect({ host, port: 5432 });
    socket.on("error", (error) => done({ result: "PROBE_CONNECTION_FAILED", code: typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code) ? error.code : null }));
    socket.once("connect", () => {
      const ssl = Buffer.alloc(8);
      ssl.writeInt32BE(8, 0);
      ssl.writeInt32BE(80877103, 4);
      socket.write(ssl);
    });
    socket.once("data", (reply) => {
      if (reply[0] !== 0x53) return done({ result: "PROBE_TLS_NOT_OFFERED" });
      tlsSocket = secure({ socket, ...tlsOptions });
      tlsSocket.on("error", (error) => done(certificateCode(error)
        ? { result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: error.code }
        : { result: "PROBE_TLS_FAILED" }));
      tlsSocket.once("secureConnect", () => {
        if (!tlsSocket.authorized) return done({ result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: null });
        tlsSocket.write(startupMessage());
      });
      tlsSocket.on("data", (chunk) => {
        chunks.push(chunk);
        const all = Buffer.concat(chunks);
        if (all.length >= 5 && all.length >= 1 + all.readInt32BE(1)) done({ tls: "VERIFIED", ...interpretFirstBackendMessage(all) });
      });
    });
  });
}

const digest = (value) => createHash("sha256").update(value, "utf8").digest();
const sameSecret = (a, b) => timingSafeEqual(digest(a), digest(b));
const safeDecode = (value) => { try { return decodeURIComponent(value); } catch { return null; } };

/** Classifies hidden input. Returns { analysis (booleans/non-secret only), credential (secret, never printed) }. */
export function analyzeConnectionInput(value, environmentUrl) {
  const input = typeof value === "string" ? value.trim() : "";
  const analysis = { inputKind: "EMPTY" };
  if (!input) return { analysis };
  let password, rawPassword = null, host = null;
  if (/^postgres(ql)?:\/\//i.test(input)) {
    analysis.inputKind = "CONNECTION_STRING";
    let url;
    try { url = new URL(input); } catch { analysis.validation = "STAGING_CONNECTION_REJECTED"; analysis.parse = "URL_UNPARSEABLE"; return { analysis }; }
    rawPassword = url.password;
    const decoded = safeDecode(rawPassword);
    Object.assign(analysis, {
      host: url.hostname, port: url.port || "(default)",
      hostInStagingRegionAllowlist: STAGING_POOLER_HOSTS.includes(url.hostname),
      userIsStagingPoolerUser: safeDecode(url.username) === POOLER_USER,
      rawPasswordContainsPercent: rawPassword.includes("%"),
      percentDecodingFails: decoded === null,
      percentDecodingChangesPasswordBytes: decoded !== null && decoded !== rawPassword,
    });
    try {
      stagingConnectionOptions({ ENVIRONMENT: "staging", BRIGHTPATH_DATABASE: "postgres", STAGING_SUPABASE_PROJECT_REF: STAGING_PROJECT, STAGING_DATABASE_URL: input });
      analysis.validation = analysis.hostInStagingRegionAllowlist ? "ACCEPTED" : "POOLER_HOST_NOT_IN_STAGING_REGION_ALLOWLIST";
    } catch (error) {
      analysis.validation = error?.code ?? "STAGING_CONNECTION_REJECTED";
    }
    if (analysis.validation !== "ACCEPTED") return { analysis };
    password = decoded;
    host = url.hostname;
  } else {
    analysis.inputKind = "PASSWORD_ONLY";
    password = typeof value === "string" ? value : "";
  }
  Object.assign(analysis, {
    passwordPresent: Boolean(password),
    passwordLooksLikePlaceholder: /^\[.*\]$/s.test(password) || /YOUR-PASSWORD/i.test(password),
    passwordHasEdgeWhitespace: password !== password.trim(),
    passwordIsAsciiAlphanumericOnly: /^[A-Za-z0-9]+$/.test(password),
  });
  if (typeof environmentUrl === "string" && environmentUrl) {
    let environmentPassword = null;
    try { environmentPassword = safeDecode(new URL(environmentUrl).password); } catch { /* reported as false */ }
    analysis.matchesCodespacesStagingDatabaseUrlPassword = environmentPassword !== null && sameSecret(password, environmentPassword);
  } else {
    analysis.matchesCodespacesStagingDatabaseUrlPassword = "NO_STAGING_DATABASE_URL_IN_ENVIRONMENT";
  }
  return { analysis, credential: { password, host } };
}

export function connectionOptions(host, password, ca) {
  if (!STAGING_POOLER_HOSTS.includes(host)) throw new Error("HOST_NOT_ALLOWLISTED");
  return { host, port: 5432, user: POOLER_USER, password, database: "postgres",
    ssl: tlsOptionsFor(host, ca), connectionTimeoutMillis: 10_000, application_name: APPLICATION_NAME };
}

export const READ_ONLY_IDENTITY_SQL = `SELECT current_database() = 'postgres' AS database_ok,
  current_user = 'postgres' AS user_ok, pg_is_in_recovery() AS replica,
  current_setting('transaction_read_only') = 'on' AS read_only,
  (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_backend_pid()) AS backend_tls,
  to_regclass('brightpath.accounts') IS NOT NULL AS accounts_table_present`;

export async function readOnlyLogin(options, clientFactory = (o) => new Client(o)) {
  const client = clientFactory(options);
  try {
    try { await client.connect(); }
    catch (error) { return { result: classifyProvisioningFailure(error, "connection"), sqlState: sqlState(error) }; }
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      const { rows: [row] } = await client.query(READ_ONLY_IDENTITY_SQL);
      await client.query("ROLLBACK");
      const identity = {
        databaseOk: row?.database_ok === true, userOk: row?.user_ok === true, replica: row?.replica === true,
        readOnly: row?.read_only === true, backendTls: row?.backend_tls === true ? "TRUE" : row?.backend_tls === false ? "FALSE" : "NULL",
        accountsTablePresent: row?.accounts_table_present === true,
      };
      return { result: "AUTHENTICATED_READ_ONLY_OK", identity };
    } catch (error) {
      return { result: classifyProvisioningFailure(error, "identity"), sqlState: sqlState(error) };
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function verdictFor(report) {
  const result = report.loginAttempt?.result;
  if (!report.loginAttempt) return "NO_LOGIN_ATTEMPTED";
  if (result === "AUTHENTICATED_READ_ONLY_OK") return "CREDENTIAL_VALID";
  if (result === "STAGING_AUTHENTICATION_FAILED") {
    return report.input?.percentDecodingChangesPasswordBytes === true
      ? "PASSWORD_REJECTED_REVIEW_URL_PERCENT_ENCODING" : "PASSWORD_REJECTED_BY_SERVER";
  }
  if (result === "STAGING_CERTIFICATE_VERIFICATION_FAILED") return "TLS_CERTIFICATE_NOT_TRUSTED";
  return "CONNECTION_OR_ROUTING_PROBLEM";
}

export async function runCheck({ environment = process.env, prompt = readSecret, probe = probePoolerHost, clientFactory,
  probeOnly = false, loadCa = loadStagingCaFile } = {}) {
  const report = {
    project: STAGING_PROJECT, poolerUser: POOLER_USER, mode: probeOnly ? "PROBE_ONLY" : "READ_ONLY_LOGIN",
    tlsVerificationDisabledInEnvironment: environment.NODE_TLS_REJECT_UNAUTHORIZED === "0",
    ambientPgEnvironmentPresent: Object.keys(environment).some((key) => /^PG/i.test(key)),
    nodeExtraCaCertsSet: Boolean(environment.NODE_EXTRA_CA_CERTS),
  };
  if (report.tlsVerificationDisabledInEnvironment) return { ...report, verdict: "REFUSED_TLS_VERIFICATION_DISABLED" };
  if (report.ambientPgEnvironmentPresent) return { ...report, verdict: "REFUSED_AMBIENT_PG_ENVIRONMENT" };
  let ca;
  try {
    ca = loadCa(environment.STAGING_DATABASE_CA_FILE);
    report.trustAnchor = "SUPABASE_ROOT_2021_CA_FINGERPRINT_VERIFIED";
  } catch (error) {
    const code = ["STAGING_CA_FILE_REQUIRED", "STAGING_CA_FILE_INVALID", "STAGING_CA_FINGERPRINT_MISMATCH"].includes(error?.code)
      ? error.code : "STAGING_CA_FILE_INVALID";
    return { ...report, trustAnchor: code, verdict: `REFUSED_${code}` };
  }
  report.probe = [];
  for (const host of STAGING_POOLER_HOSTS) report.probe.push(await probe(host, { ca }));
  const recognised = report.probe.filter((p) => p.result === "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED").map((p) => p.host);
  if (probeOnly) {
    return { ...report, verdict: recognised.length ? "PROBE_TLS_VERIFIED_POOLER_USER_RECOGNISED"
      : report.probe.some((p) => p.result === "PROBE_CERTIFICATE_VERIFICATION_FAILED") ? "TLS_CERTIFICATE_NOT_TRUSTED"
      : "PROBE_DID_NOT_RECOGNISE_POOLER_USER" };
  }

  let secret = await prompt("Paste the Staging Session Pooler connection string OR only the database password (hidden): ");
  let { analysis, credential } = analyzeConnectionInput(secret, environment.STAGING_DATABASE_URL);
  secret = "";
  report.input = analysis;
  if (!credential?.password) return { ...report, verdict: "INPUT_REJECTED_NO_LOGIN_ATTEMPTED" };

  const host = credential.host ?? (recognised.length === 1 ? recognised[0] : null);
  report.loginHost = host ?? "UNDETERMINED";
  if (!host) { credential = null; return { ...report, verdict: "POOLER_HOST_UNDETERMINED_NO_LOGIN_ATTEMPTED" }; }
  try {
    // Single attempt by design: no retry, no alternative password form.
    report.loginAttempt = await readOnlyLogin(connectionOptions(host, credential.password, ca), clientFactory);
  } finally {
    credential = null;
  }
  return { ...report, verdict: verdictFor(report) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.length !== 3 || !["--read-only", "--probe-only"].includes(process.argv[2])) {
    process.stderr.write("EXPLICIT_READ_ONLY_OR_PROBE_ONLY_FLAG_REQUIRED\n");
    process.exitCode = 1;
  } else {
    const probeOnly = process.argv[2] === "--probe-only";
    const success = probeOnly ? "PROBE_TLS_VERIFIED_POOLER_USER_RECOGNISED" : "CREDENTIAL_VALID";
    runCheck({ probeOnly }).then(
      (report) => { process.stdout.write(`${JSON.stringify(report, null, 2)}\n`); if (report.verdict !== success) process.exitCode = 1; },
      (error) => { process.stderr.write(`${error?.code === "PASSWORD_INPUT_CANCELLED" || error?.code === "INTERACTIVE_TERMINAL_REQUIRED" ? error.code : "UNEXPECTED_ERROR_DETAILS_SUPPRESSED"}\n`); process.exitCode = 1; },
    );
  }
}
