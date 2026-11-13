import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import net from "node:net";
import {
  STAGING_POOLER_HOSTS, POOLER_USER, analyzeConnectionInput, connectionOptions, interpretFirstBackendMessage,
  probePoolerHost, readOnlyLogin, runCheck, startupMessage, tlsOptionsFor, verdictFor, READ_ONLY_IDENTITY_SQL,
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
const env = (extra = {}) => ({ ...extra });

test("allowlist is limited to the Staging region Session Pooler hosts and certificate verification is fixed on", () => {
  assert.deepEqual(STAGING_POOLER_HOSTS, ["aws-0-ap-southeast-1.pooler.supabase.com", "aws-1-ap-southeast-1.pooler.supabase.com"]);
  assert.equal(POOLER_USER, `postgres.${STAGING_PROJECT}`);
  const options = connectionOptions(host, SECRET);
  assert.deepEqual(options.ssl, { servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2" });
  assert.equal(options.user, POOLER_USER);
  assert.equal(options.port, 5432);
  assert.equal(options.database, "postgres");
  assert.throws(() => connectionOptions("evil.pooler.supabase.com", SECRET));
  assert.equal(tlsOptionsFor(host).rejectUnauthorized, true);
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
  const outcome = await probePoolerHost(host, transport);
  assert.deepEqual(outcome, { host, tls: "VERIFIED", result: "POOLER_USER_RECOGNISED_PASSWORD_REQUESTED", authMethod: "SASL" });
  assert.equal(transport.tlsOptions().rejectUnauthorized, true);
  assert.equal(transport.tlsOptions().servername, host);
  assert.equal(transport.written.length, 2, "only SSLRequest and StartupMessage are sent");
  assert.equal(transport.written[0].readInt32BE(4), 80877103);
  assert.ok(transport.written.every((b) => !b.toString("latin1").includes("p\0")), "no PasswordMessage");
});

test("probe fails closed on certificate errors, missing TLS and non-allowlisted hosts", async () => {
  const certFailure = fakeTransport(Buffer.from("S"), { onOpen: (s) => s.emit("error", Object.assign(new Error("x"), { code: "SELF_SIGNED_CERT_IN_CHAIN" })) });
  assert.deepEqual(await probePoolerHost(host, certFailure), { host, result: "PROBE_CERTIFICATE_VERIFICATION_FAILED", code: "SELF_SIGNED_CERT_IN_CHAIN" });
  const unauthorized = fakeTransport(Buffer.from("S"), { onOpen: (s) => { s.authorized = false; s.emit("secureConnect"); } });
  assert.equal((await probePoolerHost(host, unauthorized)).result, "PROBE_CERTIFICATE_VERIFICATION_FAILED");
  const noTls = fakeTransport(Buffer.from("N"), { onOpen() {} });
  assert.equal((await probePoolerHost(host, noTls)).result, "PROBE_TLS_NOT_OFFERED");
  assert.equal((await probePoolerHost("example.com")).result, "HOST_NOT_ALLOWLISTED");
});

test("probe reports a refused local connection without contacting Supabase", async () => {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  const outcome = await probePoolerHost(host, { connect: () => net.connect({ host: "127.0.0.1", port }) });
  assert.equal(outcome.result, "PROBE_CONNECTION_FAILED");
  assert.equal(outcome.code, "ECONNREFUSED");
});

test("read-only login uses only a read-only transaction and redacts driver errors", async () => {
  const ok = fakeClientFactory([{ row: goodRow }]);
  const success = await readOnlyLogin(connectionOptions(host, SECRET), ok.factory);
  assert.equal(success.result, "AUTHENTICATED_READ_ONLY_OK");
  assert.equal(success.identity.backendTls, "TRUE");
  assert.deepEqual(ok.calls[0].queries, ["BEGIN TRANSACTION READ ONLY", READ_ONLY_IDENTITY_SQL, "ROLLBACK"]);
  assert.doesNotMatch(READ_ONLY_IDENTITY_SQL, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|GRANT|TRUNCATE)\b/i);
  assert.equal(ok.calls[0].ended, true);

  const denied = fakeClientFactory([{ connectError: authError() }]);
  const failure = await readOnlyLogin(connectionOptions(host, SECRET), denied.factory);
  assert.deepEqual(failure, { result: "STAGING_AUTHENTICATION_FAILED", sqlState: "28P01" });
  assert.equal(denied.calls[0].ended, true);
});

test("runCheck: wrong password yields one attempt and a server-rejection verdict without leaking the secret", async () => {
  const clients = fakeClientFactory([{ connectError: authError() }]);
  const report = await runCheck({ environment: env({ STAGING_DATABASE_URL: url("SyntheticStale1") }), prompt: async () => SECRET, probe: recognisedProbe, clientFactory: clients.factory });
  assert.equal(report.verdict, "PASSWORD_REJECTED_BY_SERVER");
  assert.equal(clients.calls.length, 1);
  assert.equal(clients.calls[0].options.host, host, "password-only input uses the single recognised pooler host");
  assert.equal(report.input.matchesCodespacesStagingDatabaseUrlPassword, false);
  assert.doesNotMatch(JSON.stringify(report), /SyntheticCredential9|SyntheticStale1|postgresql:\/\//);
});

test("runCheck: percent-decoding concern is reported offline after exactly one rejected attempt, never retried", async () => {
  for (const input of [url("Synth%41tic"), url(encodeURIComponent("Synth@tic"))]) {
    const clients = fakeClientFactory([{ connectError: authError() }]);
    const report = await runCheck({ environment: env(), prompt: async () => input, probe: recognisedProbe, clientFactory: clients.factory });
    assert.equal(clients.calls.length, 1, "exactly one password-authenticated attempt");
    assert.equal(report.input.percentDecodingChangesPasswordBytes, true);
    assert.equal(report.verdict, "PASSWORD_REJECTED_REVIEW_URL_PERCENT_ENCODING");
    assert.equal(report.loginAttempt.result, "STAGING_AUTHENTICATION_FAILED");
    assert.equal(report.loginAttempt2, undefined);
    assert.doesNotMatch(JSON.stringify(report), /Synth/);
  }
  const literal = fakeClientFactory([{ connectError: authError() }]);
  await runCheck({ environment: env(), prompt: async () => url("Synth%41tic"), probe: recognisedProbe, clientFactory: literal.factory });
  assert.equal(literal.calls[0].options.password, "SynthAtic", "the single attempt uses the decoded password, as provisioning would");
});

test("runCheck: valid credential, refusal paths and attempt limits", async () => {
  const ok = fakeClientFactory([{ row: goodRow }]);
  const valid = await runCheck({ environment: env(), prompt: async () => url(SECRET), probe: recognisedProbe, clientFactory: ok.factory });
  assert.equal(valid.verdict, "CREDENTIAL_VALID");
  assert.equal(ok.calls.length, 1);
  assert.equal(valid.loginAttempt.result, "AUTHENTICATED_READ_ONLY_OK");

  const unused = fakeClientFactory([]);
  const tlsOff = await runCheck({ environment: env({ NODE_TLS_REJECT_UNAUTHORIZED: "0" }), prompt: async () => { throw new Error("must not prompt"); }, probe: recognisedProbe, clientFactory: unused.factory });
  assert.equal(tlsOff.verdict, "REFUSED_TLS_VERIFICATION_DISABLED");

  const noHost = await runCheck({ environment: env(), prompt: async () => SECRET, probe: async (h) => ({ host: h, result: "POOLER_REJECTED_BEFORE_PASSWORD", sqlState: "XX000" }), clientFactory: unused.factory });
  assert.equal(noHost.verdict, "POOLER_HOST_UNDETERMINED_NO_LOGIN_ATTEMPTED");

  const badInput = await runCheck({ environment: env(), prompt: async () => url(SECRET, host, "postgres"), probe: recognisedProbe, clientFactory: unused.factory });
  assert.equal(badInput.verdict, "INPUT_REJECTED_NO_LOGIN_ATTEMPTED");
  assert.equal(unused.calls.length, 0);

  // A non-authentication connection failure is not retried either.
  const refused = fakeClientFactory([{ connectError: Object.assign(new Error("x"), { code: "ECONNRESET" }) }]);
  const connection = await runCheck({ environment: env(), prompt: async () => url(SECRET), probe: recognisedProbe, clientFactory: refused.factory });
  assert.equal(refused.calls.length, 1);
  assert.equal(connection.verdict, "CONNECTION_OR_ROUTING_PROBLEM");
  assert.equal(verdictFor({}), "NO_LOGIN_ATTEMPTED");
});

test("script is a guarded manual tool: explicit flag, no argument/file credential input, not imported by the app", () => {
  const source = readFileSync(new URL("../scripts/check-staging-connection-readonly.mjs", import.meta.url), "utf8");
  assert.match(source, /process\.argv\[2\] !== "--read-only"/);
  assert.doesNotMatch(source, /rejectUnauthorized:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=(?!=)/);
  assert.doesNotMatch(source, /readFileSync|writeFile|console\.log/);
  assert.equal((source.match(/readOnlyLogin\(/g) ?? []).length, 2, "one definition and exactly one call site");
  assert.doesNotMatch(source, /loginAttempt2|rawPassword\s*[,}]\s*host|retry\(/);
  for (const entry of ["worker/index.ts", "vite.config.ts", "package.json"]) {
    assert.doesNotMatch(readFileSync(new URL(`../${entry}`, import.meta.url), "utf8"), /check-staging-connection-readonly/);
  }
});
