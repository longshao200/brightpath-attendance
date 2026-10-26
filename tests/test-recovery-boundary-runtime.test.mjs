import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as boundaries from '../lib/test-resource-boundaries.mjs';

const source = readFileSync(new URL('../lib/system-recovery.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const context = { exports: {}, require: () => boundaries, crypto, TextEncoder, Date, console };
vm.runInNewContext(outputText, context);
const recovery = context.exports;
const key = 'test/2026-10-26/11111111-1111-1111-1111-111111111111.json';
const point = { source_environment: 'test', storage_key: key, status: 'HEALTHY', validation_status: 'PASS' };
const options = { environment: 'test', applicationVersion: 'synthetic' };
test('real restore function rejects foreign source before database writes or bucket reads', async () => {
  const tripwire = new Proxy({}, { get() { throw new Error('UNEXPECTED_SIDE_EFFECT'); } });
  await assert.rejects(recovery.restoreSystemRecoveryPoint(tripwire, tripwire,
    { ...point, source_environment: 'staging' }, 'synthetic-admin', [], 'RESTORE', true, options), /TEST_RESTORE_ENVIRONMENT_REJECTED/);
  await assert.rejects(recovery.restoreSystemRecoveryPoint(tripwire, tripwire,
    { ...point, storage_key: key.replace('test/', 'staging/') }, 'synthetic-admin', [], 'RESTORE', true, options), /TEST_BACKUP_KEY_REJECTED/);
});
test('valid checksum does not authorize a foreign-environment backup payload', async () => {
  const payload = { sourceEnvironment: 'staging', schemaVersion: recovery.SYSTEM_RECOVERY_SCHEMA_VERSION, tables: {} };
  const checksum = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))).toString('hex');
  const bucket = { get: async () => ({ text: async () => JSON.stringify({ payload,
    manifest: { sourceEnvironment: 'test', storageKey: key, checksumSha256: checksum } }) }) };
  const db = new Proxy({}, { get() { throw new Error('UNEXPECTED_DATABASE_WRITE'); } });
  await assert.rejects(recovery.restoreSystemRecoveryPoint(db, bucket, point,
    'synthetic-admin', [], 'RESTORE', true, options), /TEST_RESTORE_PAYLOAD_REJECTED/);
});
