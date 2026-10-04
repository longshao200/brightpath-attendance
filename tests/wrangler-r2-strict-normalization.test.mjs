import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { normalizeR2StrictBinding, r2StrictBindingsEqual } from "../lib/wrangler-r2-strict-normalization.mjs";

const require = createRequire(import.meta.url);
const base = { binding: "SYSTEM_BACKUPS", bucket_name: "brightpath-system-backups-staging" };

test("absent local jurisdiction equals reconstructed undefined remote jurisdiction", () => {
  const remote = { ...base, jurisdiction: undefined };
  assert.deepEqual(Object.getOwnPropertyNames(base), ["binding", "bucket_name"]);
  assert.deepEqual(Object.getOwnPropertyNames(remote), ["binding", "bucket_name", "jurisdiction"]);
  assert.equal(Object.hasOwn(base, "jurisdiction"), false);
  assert.equal(Object.hasOwn(remote, "jurisdiction"), true);
  assert.equal(remote.jurisdiction, undefined);
  assert.deepEqual(normalizeR2StrictBinding(remote), base);
  assert.equal(r2StrictBindingsEqual(base, remote), true);
});

test("a genuine jurisdiction remains different from absent or undefined", () => {
  assert.equal(r2StrictBindingsEqual({ ...base, jurisdiction: "eu" }, base), false);
  assert.equal(r2StrictBindingsEqual({ ...base, jurisdiction: "eu" }, { ...base, jurisdiction: undefined }), false);
});

test("binding differences remain strict conflicts", () => {
  assert.equal(r2StrictBindingsEqual(base, { ...base, binding: "OTHER_BACKUPS", jurisdiction: undefined }), false);
});

test("bucket differences remain strict conflicts", () => {
  assert.equal(r2StrictBindingsEqual(base, { ...base, bucket_name: "other-bucket", jurisdiction: undefined }), false);
});

test("installed Wrangler bundle applies only undefined-field omission to remote R2 reconstruction", async () => {
  const bundlePath = join(dirname(require.resolve("wrangler/package.json")), "wrangler-dist/cli.js");
  const bundle = await readFile(bundlePath, "utf8");
  assert.match(bundle, /configObj\.r2_buckets = \[\s*\.\.\.configObj\.r2_buckets \?\? \[\],\s*omitUndefined\(\{\s*binding: binding\.name,\s*bucket_name: binding\.bucket_name,\s*jurisdiction: binding\.jurisdiction\s*\}\)/);
});
