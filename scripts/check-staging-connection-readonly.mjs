#!/usr/bin/env node
/**
 * READ-ONLY Staging PostgreSQL connection check (manual operator tool; never imported by the app).
 *
 *   node scripts/check-staging-connection-readonly.mjs --read-only
 *
 * 1. Credential-free probe: for each allowlisted ap-southeast-1 Session Pooler host, verify the TLS
 *    certificate/hostname and ask whether the pooler knows user postgres.<staging ref>. The socket is
 *    closed as soon as the pooler asks for a password; no password is ever sent by the probe.
 * 2. Hidden prompt (terminal echo off): paste EITHER the Session Pooler connection string OR only the
 *    database password. Nothing is read from arguments, files or shell history.
 * 3. One read-only login (BEGIN TRANSACTION READ ONLY ... ROLLBACK). A second login with the
 *    undecoded URL password is made only when the first is rejected as an authentication failure
 *    AND URL percent-decoding changed the password bytes. Never more than two login attempts.
 *
 * Output: fixed codes, booleans, SQLSTATEs and non-secret routing facts only. Never passwords,
 * connection strings, digests or raw driver messages. TLS verification cannot be disabled.
 */
import { createHash, timingSafeEqual } from "node:crypto";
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

const sqlStatePattern = /^[0-9A-Z]{5}$/;
export function sqlState(error) {
  for (let e = error, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (typeof e.code === "string" && sqlStatePattern.test(e.code)) return e.code;
  }
  return null;
}

export function tlsOptionsFor(host) {
  return { servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2" };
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
export function probePoolerHost(host, { connect = net.connect, secure = tls.connect, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (!STAGING_POOLER_HOSTS.includes(host)) return Promise.resolve({ host, result: "HOST_NOT_ALLOWLISTED" });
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
      tlsSocket = secure({ socket, ...tlsOptionsFor(host) });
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
  return { analysis, credential: { password, rawPassword, host } };
}

export function connectionOptions(host, password) {
  if (!STAGING_POOLER_HOSTS.includes(host)) throw new Error("HOST_NOT_ALLOWLISTED");
  return { host, port: 5432, user: POOLER_USER, password, database: "postgres",
    ssl: tlsOptionsFor(host), connectionTimeoutMillis: 10_000, application_name: APPLICATION_NAME };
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
  const first = report.loginAttempt1?.result, second = report.loginAttempt2?.result;
  if (first === "AUTHENTICATED_READ_ONLY_OK") return "CREDENTIAL_VALID";
  if (second === "AUTHENTICATED_READ_ONLY_OK") return "URL_PERCENT_DECODING_DEFECT";
  if (first === "STAGING_AUTHENTICATION_FAILED") return "PASSWORD_REJECTED_BY_SERVER";
  if (first === "STAGING_CERTIFICATE_VERIFICATION_FAILED") return "TLS_CERTIFICATE_NOT_TRUSTED";
  if (!report.loginAttempt1) return "NO_LOGIN_ATTEMPTED";
  return "CONNECTION_OR_ROUTING_PROBLEM";
}

export async function runCheck({ environment = process.env, prompt = readSecret, probe = probePoolerHost, clientFactory } = {}) {
  const report = {
    project: STAGING_PROJECT, poolerUser: POOLER_USER,
    tlsVerificationDisabledInEnvironment: environment.NODE_TLS_REJECT_UNAUTHORIZED === "0",
    nodeExtraCaCertsSet: Boolean(environment.NODE_EXTRA_CA_CERTS),
  };
  if (report.tlsVerificationDisabledInEnvironment) return { ...report, verdict: "REFUSED_TLS_VERIFICATION_DISABLED" };
  report.probe = [];
  for (const host of STAGING_POOLER_HOSTS) report.probe.push(await probe(host));
  const recognised = report.probe.filter((p) => p.result === "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED").map((p) => p.host);

  let secret = await prompt("Paste the Staging Session Pooler connection string OR only the database password (hidden): ");
  let { analysis, credential } = analyzeConnectionInput(secret, environment.STAGING_DATABASE_URL);
  secret = "";
  report.input = analysis;
  if (!credential?.password) return { ...report, verdict: "INPUT_REJECTED_NO_LOGIN_ATTEMPTED" };

  const host = credential.host ?? (recognised.length === 1 ? recognised[0] : null);
  report.loginHost = host ?? "UNDETERMINED";
  if (!host) { credential = null; return { ...report, verdict: "POOLER_HOST_UNDETERMINED_NO_LOGIN_ATTEMPTED" }; }
  try {
    report.loginAttempt1 = await readOnlyLogin(connectionOptions(host, credential.password), clientFactory);
    if (report.loginAttempt1.result === "STAGING_AUTHENTICATION_FAILED" && analysis.percentDecodingChangesPasswordBytes === true) {
      report.loginAttempt2 = await readOnlyLogin(connectionOptions(host, credential.rawPassword), clientFactory);
    }
  } finally {
    credential = null;
  }
  return { ...report, verdict: verdictFor(report) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.length !== 3 || process.argv[2] !== "--read-only") {
    process.stderr.write("EXPLICIT_READ_ONLY_FLAG_REQUIRED\n");
    process.exitCode = 1;
  } else {
    runCheck().then(
      (report) => { process.stdout.write(`${JSON.stringify(report, null, 2)}\n`); if (report.verdict !== "CREDENTIAL_VALID") process.exitCode = 1; },
      (error) => { process.stderr.write(`${error?.code === "PASSWORD_INPUT_CANCELLED" || error?.code === "INTERACTIVE_TERMINAL_REQUIRED" ? error.code : "UNEXPECTED_ERROR_DETAILS_SUPPRESSED"}\n`); process.exitCode = 1; },
    );
  }
}
