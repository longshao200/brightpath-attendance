import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { once } from "node:events";
import net from "node:net";
import {
  STAGING_POOLER_HOSTS, POOLER_USER, analyzeConnectionInput, connectionOptions, interpretFirstBackendMessage,
  probePoolerHost, readOnlyLogin, runCheck, startupMessage, tlsOptionsFor, verdictFor, READ_ONLY_IDENTITY_SQL,
  loadStagingCaFile, SUPABASE_ROOT_2021_CA_SHA256,
} from "../scripts/check-staging-connection-readonly.mjs";
import { STAGING_PROJECT } from "../scripts/provision-main-admin.mjs";

// Synthetic credentials only; no real database or network endpoint is contacted.
const host = STAGING_POOLER_HOSTS[1];
const SECRET = "SyntheticCredential9";
const url = (password, h = host, user = POOLER_USER) => `postgresql://${user}:${password}@${h}:5432/postgres`;

function backendMessage(type, payload) {
  const header = Buffer.alloc(5);
  header.write(type, 0, "latin1");
  header.writeInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
}
const authRequest = (method) => { const b = Buffer.alloc(4); b.writeInt32BE(method); return backendMessage("R", b); };
const errorResponse = (code, message) => backendMessage("E", Buffer.from(`SFATAL\0C${code}\0M${message}\0\0`, "utf8"));

function fakeClientFactory(outcomes) {
  const calls = [];
  const factory = (options) => {
    if (calls.length >= outcomes.length) throw new Error("UNEXPECTED_ADDITIONAL_LOGIN_ATTEMPT");
    const outcome = outcomes[calls.length];
    const record = { options, queries: [], ended: false };
    calls.push(record);
    return {
      async connect() { if (outcome.connectError) throw outcome.connectError; },
      async query(sql) {
        record.queries.push(sql);
        return sql === READ_ONLY_IDENTITY_SQL ? { rows: [outcome.row] } : { rows: [] };
      },
      async end() { record.ended = true; },
    };
  };
  return { factory, calls };
}
const authError = () => Object.assign(new Error(`password authentication failed ${SECRET}`), { code: "28P01" });
const goodRow = { database_ok: true, user_ok: true, replica: false, read_only: true, backend_tls: true, accounts_table_present: true };
const recognisedProbe = async (h) => ({ host: h, tls: "VERIFIED", result: h === host ? "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED" : "POOLER_REJECTED_BEFORE_PASSWORD" });
// Reuses the committed synthetic loopback-only pooler TLS fixtures (never Supabase material).
const fixture = (name) => new URL(`./fixtures/test-pooler-tls/${name}`, import.meta.url);
const SYNTHETIC_CA_PATH = fileURLToPath(fixture("ca.pem"));
const CA = readFileSync(SYNTHETIC_CA_PATH, "utf8");
const SYNTHETIC_CA_SHA256 = new X509Certificate(CA).fingerprint256;
const loadSyntheticCa = (path) => loadStagingCaFile(path, { expectedSha256: SYNTHETIC_CA_SHA256 });
const env = (extra = {}) => ({ STAGING_DATABASE_CA_FILE: SYNTHETIC_CA_PATH, ...extra });
const run = (options) => runCheck({ loadCa: loadSyntheticCa, ...options });

test("allowlist is limited to the Staging region Session Pooler hosts and certificate verification is fixed on", () => {
  assert.deepEqual(STAGING_POOLER_HOSTS, ["aws-0-ap-southeast-1.pooler.supabase.com", "aws-1-ap-southeast-1.pooler.supabase.com"]);
  assert.equal(POOLER_USER, `postgres.${STAGING_PROJECT}`);
  const options = connectionOptions(host, SECRET, CA);
  assert.deepEqual(options.ssl, { servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2", ca: CA });
  assert.equal(options.user, POOLER_USER);
  assert.equal(options.port, 5432);
  assert.equal(options.database, "postgres");
  assert.throws(() => connectionOptions("evil.pooler.supabase.com", SECRET, CA));
  assert.equal(tlsOptionsFor(host, CA).rejectUnauthorized, true);
  assert.throws(() => tlsOptionsFor(host), /STAGING_CA_FILE_REQUIRED/, "no system-root fallback");
  assert.throws(() => connectionOptions(host, SECRET), /STAGING_CA_FILE_REQUIRED/);
});

test("percent-decoding analysis distinguishes intact, altered and placeholder passwords without exposing them", () => {
  const plain = analyzeConnectionInput(url(SECRET));
  assert.equal(plain.analysis.validation, "ACCEPTED");
  assert.equal(plain.analysis.percentDecodingChangesPasswordBytes, false);
  assert.equal(plain.credential.password, SECRET);

  const encoded = analyzeConnectionInput(url(encodeURIComponent("Synth@tic:pa/ss")));
  assert.equal(encoded.analysis.percentDecodingChangesPasswordBytes, true);
  assert.equal(encoded.credential.password, "Synth@tic:pa/ss");

  const literalPercent = analyzeConnectionInput(url("Synth%41tic"));
  assert.equal(literalPercent.analysis.percentDecodingChangesPasswordBytes, true);
  assert.equal(literalPercent.credential.password, "SynthAtic");
  assert.deepEqual(Object.keys(literalPercent.credential).sort(), ["host", "password"], "no alternative password form is retained");

  assert.equal(analyzeConnectionInput(url("[Synthetic]")).analysis.passwordLooksLikePlaceholder, true);
  assert.equal(analyzeConnectionInput(url("[YOUR-PASSWORD]")).analysis.passwordLooksLikePlaceholder, true);
  assert.equal(analyzeConnectionInput(url("Synth%zztic")).analysis.percentDecodingFails, true);

  const passwordOnly = analyzeConnectionInput("Synthetic%41 ");
  assert.equal(passwordOnly.analysis.inputKind, "PASSWORD_ONLY");
  assert.equal(passwordOnly.credential.password, "Synthetic%41 ", "password-only input is never percent-decoded");
  assert.equal(passwordOnly.analysis.passwordHasEdgeWhitespace, true);

  for (const result of [plain, encoded, literalPercent, passwordOnly]) {
    assert.doesNotMatch(JSON.stringify(result.analysis), /Synth|SyntheticCredential9/);
  }
});

test("connection-string validation rejects wrong user, wrong region, transaction port and direct host", () => {
  assert.equal(analyzeConnectionInput(url(SECRET, host, "postgres")).analysis.validation, "STAGING_CONNECTION_REJECTED");
  assert.equal(analyzeConnectionInput(url(SECRET, "aws-0-us-east-1.pooler.supabase.com")).analysis.validation, "POOLER_HOST_NOT_IN_STAGING_REGION_ALLOWLIST");
  assert.equal(analyzeConnectionInput(url(SECRET).replace(":5432", ":6543")).analysis.validation, "STAGING_CONNECTION_REJECTED");
  assert.equal(analyzeConnectionInput(`postgresql://postgres:${SECRET}@db.${STAGING_PROJECT}.supabase.co:5432/postgres`).analysis.validation, "POOLER_HOST_NOT_IN_STAGING_REGION_ALLOWLIST");
  assert.equal(analyzeConnectionInput("").analysis.inputKind, "EMPTY");
  assert.equal(analyzeConnectionInput(url(SECRET, "aws-0-us-east-1.pooler.supabase.com")).credential, undefined);
});

test("comparison with the Codespaces STAGING_DATABASE_URL reports only a boolean", () => {
  assert.equal(analyzeConnectionInput(SECRET, url(SECRET)).analysis.matchesCodespacesStagingDatabaseUrlPassword, true);
  assert.equal(analyzeConnectionInput(SECRET, url("SyntheticOther1")).analysis.matchesCodespacesStagingDatabaseUrlPassword, false);
  assert.equal(analyzeConnectionInput(SECRET, "not a url").analysis.matchesCodespacesStagingDatabaseUrlPassword, false);
  assert.equal(analyzeConnectionInput(SECRET).analysis.matchesCodespacesStagingDatabaseUrlPassword, "NO_STAGING_DATABASE_URL_IN_ENVIRONMENT");
});

test("backend message interpretation returns fixed codes and SQLSTATE only", () => {
  assert.deepEqual(interpretFirstBackendMessage(authRequest(10)), { result: "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED", authMethod: "SASL" });
  assert.deepEqual(interpretFirstBackendMessage(errorResponse("XX000", "Tenant or user not found")), { result: "POOLER_REJECTED_BEFORE_PASSWORD", sqlState: "XX000" });
  assert.deepEqual(interpretFirstBackendMessage(Buffer.from("Z")), { result: "PROBE_INCOMPLETE_RESPONSE" });
  const startup = startupMessage();
  assert.equal(startup.readInt32BE(0), startup.length);
  assert.equal(startup.readInt32BE(4), 196608);
  assert.match(startup.toString("utf8"), new RegExp(`user\\0${POOLER_USER}\\0database\\0postgres\\0`));
  assert.doesNotMatch(startup.toString("utf8"), /password/i);
});

function fakeTransport(firstReply, tlsBehaviour) {
  const written = [];
  let tlsOptions;
  const socket = Object.assign(new EventEmitter(), { write: (b) => written.push(Buffer.from(b)), destroy() {} });
  const connect = () => { setImmediate(() => { socket.emit("connect"); setImmediate(() => socket.emit("data", firstReply)); }); return socket; };
  const secure = (options) => {
    tlsOptions = options;
    const tlsSocket = Object.assign(new EventEmitter(), { authorized: true, write: (b) => { written.push(Buffer.from(b)); tlsBehaviour.afterStartup?.(tlsSocket); }, destroy() {} });
    setImmediate(() => tlsBehaviour.onOpen(tlsSocket));
    return tlsSocket;
  };
  return { connect, secure, written, tlsOptions: () => tlsOptions };
}

test("credential-free probe verifies TLS, sends no password and disconnects when a password is requested", async () => {
  const transport = fakeTransport(Buffer.from("S"), {
    onOpen: (s) => s.emit("secureConnect"),
    afterStartup: (s) => setImmediate(() => s.emit("data", authRequest(10))),
  });
  const outcome = await probePoolerHost(host, { ...transport, ca: CA });
  assert.deepEqual(outcome, { host, tls: "VERIFIED", result: "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED", authMethod: "SASL" });
  assert.equal(transport.tlsOptions().rejectUnauthorized, true);
  assert.equal(transport.tlsOptions().servername, host);
  assert.equal(transport.tlsOptions().ca, CA);
  assert.equal(transport.written.length, 2, "only SSLRequest and StartupMessage are sent");
  assert.equal(transport.written[0].readInt32BE(4), 80877103);
  assert.ok(transport.written.every((b) => !b.toString("latin1").includes("p\0")), "no PasswordMessage");
});

test("probe fails closed on certificate errors, missing TLS and non-allowlisted hosts", async () => {
  const certFailure = fakeTransport(Buffer.from("S"), { onOpen: (s) => s.emit("error", Object.assign(new Error("x"), { code: "SELF_SIGNED_CERT_IN_CHAIN" })) });
  assert.deepEqual(await probePoolerHost(host, { ...certFailure, ca: CA }), { host, result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: "SELF_SIGNED_CERT_IN_CHAIN" });
  const unauthorized = fakeTransport(Buffer.from("S"), { onOpen: (s) => { s.authorized = false; s.emit("secureConnect"); } });
  assert.equal((await probePoolerHost(host, { ...unauthorized, ca: CA })).result, "PROBE_CERTIFICATE_VERIFICATION_FAILED");
  const noTls = fakeTransport(Buffer.from("N"), { onOpen() {} });
  assert.equal((await probePoolerHost(host, { ...noTls, ca: CA })).result, "PROBE_TLS_NOT_OFFERED");
  assert.equal((await probePoolerHost("example.com", { ca: CA })).result, "HOST_NOT_ALLOWLISTED");
  let connected = false;
  assert.equal((await probePoolerHost(host, { connect: () => { connected = true; } })).result, "STAGING_CA_FILE_REQUIRED");
  assert.equal(connected, false, "no network access without a trust anchor");
});

test("probe reports a refused local connection without contacting Supabase", async () => {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  const outcome = await probePoolerHost(host, { ca: CA, connect: () => net.connect({ host: "127.0.0.1", port }) });
  assert.equal(outcome.result, "PROBE_CONNECTION_FAILED");
  assert.equal(outcome.code, "ECONNREFUSED");
});

test("read-only login uses only a read-only transaction and redacts driver errors", async () => {
  const ok = fakeClientFactory([{ row: goodRow }]);
  const success = await readOnlyLogin(connectionOptions(host, SECRET, CA), ok.factory);
  assert.equal(success.result, "AUTHENTICATED_READ_ONLY_OK");
  assert.equal(success.identity.backendTls, "TRUE");
  assert.deepEqual(ok.calls[0].queries, ["BEGIN TRANSACTION READ ONLY", READ_ONLY_IDENTITY_SQL, "ROLLBACK"]);
  assert.doesNotMatch(READ_ONLY_IDENTITY_SQL, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|GRANT|TRUNCATE)\b/i);
  assert.equal(ok.calls[0].ended, true);

  const denied = fakeClientFactory([{ connectError: authError() }]);
  const failure = await readOnlyLogin(connectionOptions(host, SECRET, CA), denied.factory);
  assert.deepEqual(failure, { result: "STAGING_AUTHENTICATION_FAILED", sqlState: "28P01" });
  assert.equal(denied.calls[0].ended, true);
});

test("runCheck: wrong password yields one attempt and a server-rejection verdict without leaking the secret", async () => {
  const clients = fakeClientFactory([{ connectError: authError() }]);
  const report = await run({ environment: env({ STAGING_DATABASE_URL: url("SyntheticStale1") }), prompt: async () => SECRET, probe: recognisedProbe, clientFactory: clients.factory });
  assert.equal(report.verdict, "PASSWORD_REJECTED_BY_SERVER");
  assert.equal(clients.calls.length, 1);
  assert.equal(clients.calls[0].options.host, host, "password-only input uses the single recognised pooler host");
  assert.equal(report.input.matchesCodespacesStagingDatabaseUrlPassword, false);
  assert.doesNotMatch(JSON.stringify(report), /SyntheticCredential9|SyntheticStale1|postgresql:\/\//);
});

test("runCheck: percent-decoding concern is reported offline after exactly one rejected attempt, never retried", async () => {
  for (const input of [url("Synth%41tic"), url(encodeURIComponent("Synth@tic"))]) {
    const clients = fakeClientFactory([{ connectError: authError() }]);
    const report = await run({ environment: env(), prompt: async () => input, probe: recognisedProbe, clientFactory: clients.factory });
    assert.equal(clients.calls.length, 1, "exactly one password-authenticated attempt");
    assert.equal(report.input.percentDecodingChangesPasswordBytes, true);
    assert.equal(report.verdict, "PASSWORD_REJECTED_REVIEW_URL_PERCENT_ENCODING");
    assert.equal(report.loginAttempt.result, "STAGING_AUTHENTICATION_FAILED");
    assert.equal(report.loginAttempt2, undefined);
    assert.doesNotMatch(JSON.stringify(report), /Synth/);
  }
  const literal = fakeClientFactory([{ connectError: authError() }]);
  await run({ environment: env(), prompt: async () => url("Synth%41tic"), probe: recognisedProbe, clientFactory: literal.factory });
  assert.equal(literal.calls[0].options.password, "SynthAtic", "the single attempt uses the decoded password, as provisioning would");
});

test("runCheck: valid credential, refusal paths and attempt limits", async () => {
  const ok = fakeClientFactory([{ row: goodRow }]);
  const valid = await run({ environment: env(), prompt: async () => url(SECRET), probe: recognisedProbe, clientFactory: ok.factory });
  assert.equal(valid.verdict, "CREDENTIAL_VALID");
  assert.equal(ok.calls.length, 1);
  assert.equal(valid.loginAttempt.result, "AUTHENTICATED_READ_ONLY_OK");

  const unused = fakeClientFactory([]);
  const tlsOff = await run({ environment: env({ NODE_TLS_REJECT_UNAUTHORIZED: "0" }), prompt: async () => { throw new Error("must not prompt"); }, probe: recognisedProbe, clientFactory: unused.factory });
  assert.equal(tlsOff.verdict, "REFUSED_TLS_VERIFICATION_DISABLED");

  const noHost = await run({ environment: env(), prompt: async () => SECRET, probe: async (h) => ({ host: h, result: "POOLER_REJECTED_BEFORE_PASSWORD", sqlState: "XX000" }), clientFactory: unused.factory });
  assert.equal(noHost.verdict, "POOLER_HOST_UNDETERMINED_NO_LOGIN_ATTEMPTED");

  const badInput = await run({ environment: env(), prompt: async () => url(SECRET, host, "postgres"), probe: recognisedProbe, clientFactory: unused.factory });
  assert.equal(badInput.verdict, "INPUT_REJECTED_NO_LOGIN_ATTEMPTED");
  assert.equal(unused.calls.length, 0);

  // A non-authentication connection failure is not retried either.
  const refused = fakeClientFactory([{ connectError: Object.assign(new Error("x"), { code: "ECONNRESET" }) }]);
  const connection = await run({ environment: env(), prompt: async () => url(SECRET), probe: recognisedProbe, clientFactory: refused.factory });
  assert.equal(refused.calls.length, 1);
  assert.equal(connection.verdict, "CONNECTION_OR_ROUTING_PROBLEM");
  assert.equal(verdictFor({}), "NO_LOGIN_ATTEMPTED");
});

test("script is a guarded manual tool: explicit flag, no argument/file credential input, not imported by the app", () => {
  const source = readFileSync(new URL("../scripts/check-staging-connection-readonly.mjs", import.meta.url), "utf8");
  assert.match(source, /\["--read-only", "--probe-only"\]\.includes\(process\.argv\[2\]\)/);
  assert.doesNotMatch(source, /rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=(?!=)|checkServerIdentity/);
  assert.doesNotMatch(source, /writeFile|appendFile|console\.log|https?:\/\//);
  assert.doesNotMatch(source, /readFileSync|X509Certificate|function loadStagingCaFile/, "CA handling comes only from the shared helper");
  assert.match(source, /from "\.\/staging-database-ca\.mjs"/);
  const shared = readFileSync(new URL("../scripts/staging-database-ca.mjs", import.meta.url), "utf8");
  assert.equal((shared.match(/read\(path, "utf8"\)/g) ?? []).length, 1, "only the CA file is read from disk");
  assert.match(readFileSync(new URL("../scripts/provision-main-admin.mjs", import.meta.url), "utf8"), /from "\.\/staging-database-ca\.mjs"/,
    "provisioning uses the same helper");
  assert.equal(SUPABASE_ROOT_2021_CA_SHA256,
    "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA");
  assert.equal((source.match(/readOnlyLogin\(/g) ?? []).length, 2, "one definition and exactly one call site");
  assert.doesNotMatch(source, /loginAttempt2|rawPassword\s*[,}]\s*host|retry\(/);
  for (const entry of ["worker/index.ts", "vite.config.ts", "package.json"]) {
    assert.doesNotMatch(readFileSync(new URL(`../${entry}`, import.meta.url), "utf8"), /check-staging-connection-readonly/);
  }
});

test("CA file: only one valid self-signed CA with the expected fingerprint is accepted; failures redact path and content", async () => {
  assert.equal(loadSyntheticCa(SYNTHETIC_CA_PATH), CA);
  assert.throws(() => loadStagingCaFile(SYNTHETIC_CA_PATH), { code: "STAGING_CA_FINGERPRINT_MISMATCH" }, "default pin is the Supabase root, not the synthetic CA");
  for (const missing of [undefined, ""]) assert.throws(() => loadStagingCaFile(missing), { code: "STAGING_CA_FILE_REQUIRED" });
  const dir = await mkdtemp(join(tmpdir(), "brightpath-staging-ca-"));
  try {
    const candidates = {
      text: "not a certificate",
      leaf: readFileSync(fixture("server.pem"), "utf8"),
      privateKey: readFileSync(fixture("server-key.pem"), "utf8"),
      bundle: CA + CA,
      oversized: CA + " ".repeat(70_000),
    };
    for (const [name, content] of Object.entries(candidates)) {
      const path = join(dir, `synthetic-${name}.pem`);
      await writeFile(path, content);
      let error;
      try { loadSyntheticCa(path); } catch (caught) { error = caught; }
      assert.equal(error?.code, "STAGING_CA_FILE_INVALID", name);
      assert.doesNotMatch(`${error.message} ${error.stack}`, /synthetic-|BEGIN|brightpath-staging-ca-/, `${name} must not leak path/content`);
    }
    let missingError;
    try { loadSyntheticCa(join(dir, "does-not-exist.pem")); } catch (caught) { missingError = caught; }
    assert.equal(missingError?.code, "STAGING_CA_FILE_INVALID");
    assert.doesNotMatch(missingError.message, /does-not-exist/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const { validFrom, validTo } = new X509Certificate(CA);
  assert.throws(() => loadStagingCaFile(SYNTHETIC_CA_PATH, { expectedSha256: SYNTHETIC_CA_SHA256, now: Date.parse(validTo) + 1 }), { code: "STAGING_CA_FILE_INVALID" }, "expired");
  assert.throws(() => loadStagingCaFile(SYNTHETIC_CA_PATH, { expectedSha256: SYNTHETIC_CA_SHA256, now: Date.parse(validFrom) - 1 }), { code: "STAGING_CA_FILE_INVALID" }, "not yet valid");
});

test("runCheck refuses before any network access, prompt or login when the trust anchor or environment is unsafe", async () => {
  const forbidden = { prompt: async () => { throw new Error("must not prompt"); }, probe: async () => { throw new Error("must not probe"); } };
  const unused = fakeClientFactory([]);
  const missing = await run({ environment: { STAGING_DATABASE_CA_FILE: undefined }, ...forbidden, clientFactory: unused.factory });
  assert.equal(missing.verdict, "REFUSED_STAGING_CA_FILE_REQUIRED");
  const pinned = await runCheck({ environment: env(), ...forbidden, clientFactory: unused.factory });
  assert.equal(pinned.verdict, "REFUSED_STAGING_CA_FINGERPRINT_MISMATCH", "the real loader enforces the Supabase root pin");
  const ambient = await run({ environment: env({ PGSSLMODE: "disable" }), ...forbidden, clientFactory: unused.factory });
  assert.equal(ambient.verdict, "REFUSED_AMBIENT_PG_ENVIRONMENT");
  const tlsOff = await run({ environment: env({ NODE_TLS_REJECT_UNAUTHORIZED: "0" }), ...forbidden, clientFactory: unused.factory });
  assert.equal(tlsOff.verdict, "REFUSED_TLS_VERIFICATION_DISABLED");
  assert.equal(unused.calls.length, 0);
  for (const report of [missing, pinned, ambient]) assert.doesNotMatch(JSON.stringify(report), /fixtures|BEGIN CERTIFICATE/);
});

test("probe-only mode passes the verified CA to the probe and never prompts or attempts a password login", async () => {
  const seen = [];
  const unused = fakeClientFactory([]);
  const report = await run({ environment: env(), probeOnly: true, clientFactory: unused.factory,
    prompt: async () => { throw new Error("must not prompt"); },
    probe: async (h, options) => { seen.push(options.ca); return recognisedProbe(h); } });
  assert.equal(report.verdict, "PROBE_TLS_VERIFIED_POOLER_USER_RECOGNISED");
  assert.equal(report.mode, "PROBE_ONLY");
  assert.equal(report.trustAnchor, "SUPABASE_ROOT_2021_CA_FINGERPRINT_VERIFIED");
  assert.deepEqual(seen, [CA, CA]);
  assert.equal(report.loginAttempt, undefined);
  assert.equal(unused.calls.length, 0);
  const untrusted = await run({ environment: env(), probeOnly: true, clientFactory: unused.factory, prompt: async () => { throw new Error("must not prompt"); },
    probe: async (h) => ({ host: h, result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: "SELF_SIGNED_CERT_IN_CHAIN" }) });
  assert.equal(untrusted.verdict, "TLS_CERTIFICATE_NOT_TRUSTED");

  const clients = fakeClientFactory([{ row: goodRow }]);
  await run({ environment: env(), prompt: async () => url(SECRET), probe: recognisedProbe, clientFactory: clients.factory });
  assert.equal(clients.calls[0].options.ssl.ca, CA, "the single login uses the same verified trust anchor");
  assert.equal(clients.calls[0].options.ssl.rejectUnauthorized, true);
  assert.equal(clients.calls[0].options.ssl.servername, host);
});

test("real loopback TLS probe: pinned synthetic CA and pooler hostname verify; wrong CA or hostname fail closed; no password sent", async (t) => {
  const key = readFileSync(fixture("server-key.pem")), cert = readFileSync(fixture("server.pem"));
  const received = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (sslRequest) => {
      received.push(sslRequest);
      socket.write("S");
      const secure = new tls.TLSSocket(socket, { isServer: true, key, cert });
      secure.on("error", () => {});
      secure.on("data", (chunk) => { received.push(chunk); secure.write(authRequest(10)); });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const loopback = () => net.connect({ host: "127.0.0.1", port: server.address().port });
  const certHost = STAGING_POOLER_HOSTS[0]; // the synthetic server certificate names aws-0 only

  assert.deepEqual(await probePoolerHost(certHost, { ca: CA, connect: loopback, timeoutMs: 5000 }),
    { host: certHost, tls: "VERIFIED", result: "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED", authMethod: "SASL" });
  const wrongCa = await probePoolerHost(certHost, { ca: tls.rootCertificates[0], connect: loopback, timeoutMs: 5000 });
  assert.equal(wrongCa.result, "PROBE_CERTIFICATE_VERIFICATION_FAILED");
  const wrongName = await probePoolerHost(STAGING_POOLER_HOSTS[1], { ca: CA, connect: loopback, timeoutMs: 5000 });
  assert.deepEqual(wrongName, { host: STAGING_POOLER_HOSTS[1], result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  const plaintext = received.filter((b) => b.length > 8).map((b) => b.toString("latin1")).join("|");
  assert.match(plaintext, new RegExp(`user\\0${POOLER_USER}`));
  assert.ok(received.every((b) => b[0] !== 0x70), "no PasswordMessage ('p') was ever sent");
});
