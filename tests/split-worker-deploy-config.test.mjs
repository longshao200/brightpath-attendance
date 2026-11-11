// Phase 3B-2 split-Worker deployment contract (prepared Staging configs; nothing deployed).
// Shared API: no public surface, no Cron, cross-script TEACHER_UPDATES without migrations,
// the SAME Staging Hyperdrive/R2/vars as the legacy Worker. Frontends: assets + ONLY the API
// Service Binding. Legacy Staging Worker: unchanged single Cron + Durable Object owner.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// The configs use only whole-line // comments, so stripping those yields plain JSON.
const jsonc = (path) => JSON.parse(read(path).split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n"));
const legacy = jsonc("wrangler.staging.jsonc");
const api = jsonc("apps/api/wrangler.staging.jsonc");
const teacher = jsonc("apps/teacher/wrangler.staging.jsonc");
const admin = jsonc("apps/admin/wrangler.staging.jsonc");

test("the legacy Staging Worker stays the single Cron and Durable Object owner (config unchanged)", () => {
  assert.equal(legacy.name, "brightpath-attendance-staging");
  assert.deepEqual(legacy.triggers, { crons: ["* * * * *"] });
  assert.deepEqual(legacy.durable_objects, { bindings: [{ name: "TEACHER_UPDATES", class_name: "TeacherUpdates" }] });
  assert.deepEqual(legacy.migrations, [{ tag: "teacher-updates-v1", new_sqlite_classes: ["TeacherUpdates"] }]);
});

test("Shared API: no public surface, no Cron, deploys the build output directly (no generated legacy_env config)", () => {
  assert.equal(api.name, "brightpath-shared-api-staging");
  assert.equal(api.main, "dist/server/index.js");
  assert.equal(api.no_bundle, true);
  assert.equal(api.workers_dev, false);
  assert.equal(api.preview_urls, false);
  for (const key of ["routes", "route", "assets", "migrations", "legacy_env", "env", "services"]) assert.equal(api[key], undefined, key);
  assert.deepEqual(api.triggers, { crons: [] }, "single Cron owner: the API declares none");
});

test("Shared API binds the legacy-owned TEACHER_UPDATES namespace across scripts, without migrations", () => {
  assert.deepEqual(api.durable_objects, { bindings: [{ name: "TEACHER_UPDATES", class_name: "TeacherUpdates", script_name: legacy.name }] });
  assert.equal(api.migrations, undefined, "no new namespace, no transfer, no reset");
});

test("Shared API uses exactly the legacy Staging database, R2 bucket, vars and secret names", () => {
  assert.deepEqual(api.hyperdrive, legacy.hyperdrive);
  assert.deepEqual(api.r2_buckets, legacy.r2_buckets);
  assert.deepEqual(api.vars, legacy.vars, "same vars; GOOGLE_CALENDAR_REDIRECT_URI stays the registered legacy callback");
  assert.deepEqual(api.secrets, legacy.secrets);
  assert.equal(api.compatibility_date, legacy.compatibility_date);
  assert.deepEqual(api.compatibility_flags, legacy.compatibility_flags);
  for (const flag of ["PORTAL_ACCEPT_LEGACY_SESSIONS", "SHARED_API_DIAGNOSTICS", "TEACHER_PORTAL_BASE_URL", "ADMIN_PORTAL_BASE_URL", "PUBLIC_QR_BASE_URL"]) assert.equal(api.vars[flag], undefined, `${flag} stays unset until approved`);
});

test("frontends: static assets plus ONLY the Shared API Service Binding on the portal's own entrypoint", () => {
  for (const [config, entrypoint, name] of [[teacher, "TeacherPortalApi", "brightpath-teacher-portal-staging"], [admin, "AdminPortalApi", "brightpath-admin-portal-staging"]]) {
    assert.equal(config.name, name);
    assert.equal(config.main, "dist/server/index.js");
    assert.equal(config.no_bundle, true);
    assert.deepEqual(config.assets, { binding: "ASSETS", directory: "dist/client" });
    assert.deepEqual(config.services, [{ binding: "API", service: api.name, entrypoint }]);
    for (const key of ["hyperdrive", "r2_buckets", "d1_databases", "durable_objects", "migrations", "triggers", "vars", "secrets", "kv_namespaces", "routes", "route", "legacy_env"]) assert.equal(config[key], undefined, `${name}: ${key}`);
  }
});

test("no hostname is invented: no routes or custom domains in any split-Worker config", () => {
  for (const path of ["apps/api/wrangler.staging.jsonc", "apps/teacher/wrangler.staging.jsonc", "apps/admin/wrangler.staging.jsonc"]) {
    assert.doesNotMatch(read(path), /"routes?"\s*:|custom_domain|zone_name|"pattern"\s*:/, path);
  }
});

test("frontend Worker code forwards /api/* to the binding and holds no server-side data access", () => {
  const entry = read("apps/portal-frontend/worker/frontend-entry.ts");
  assert.match(entry, /if \(isApiPath\(new URL\(request\.url\)\.pathname\)\) return forwardToSharedApi\(request, env\.API\);/);
  assert.doesNotMatch(entry, /getDb|HYPERDRIVE|SYSTEM_BACKUPS|TEACHER_UPDATES|x-brightpath-(portal|audience|role|actor)/);
  for (const portal of ["teacher", "admin"]) {
    assert.match(read(`apps/${portal}/worker/entry.ts`), /export \{ default \} from "\.\.\/\.\.\/portal-frontend\/worker\/frontend-entry";/);
    assert.match(read(`apps/${portal}/wrangler.jsonc`), /"main": "\.\/worker\/entry\.ts"/);
  }
});
