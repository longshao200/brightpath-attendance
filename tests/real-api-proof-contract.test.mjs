// Phase 3A real API build proof: static contracts kept in the main suite.
// The executable proof (vinext API-only build + Miniflare + local D1/PostgreSQL)
// is `npm run proof:real-api` and is not part of the CI shards.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");
const jsonc = (path) => JSON.parse(read(path).replace(/^\s*\/\/.*$/gm, ""));
const walk = (dir) => readdirSync(join(root, dir)).flatMap((name) => statSync(join(root, dir, name)).isDirectory() ? walk(`${dir}/${name}`) : [`${dir}/${name}`]);

test("API-only proof routes re-export the real handlers unchanged (no copied logic)", () => {
  const routes = walk("spikes/real-api/app").filter((path) => path.endsWith("/route.ts") && !path.includes("/api/proof/"));
  assert.deepEqual(routes.map((path) => path.replace("spikes/real-api/", "")).sort(), ["app/api/app/route.ts", "app/api/auth/me/route.ts", "app/api/google-calendar/route.ts", "app/api/zoom-schedule/route.ts"]);
  for (const path of routes) {
    const code = read(path).replace(/^\s*\/\/.*$/gm, "").trim();
    const real = path.replace("spikes/real-api/", "");
    const match = code.match(/^export \{ ([A-Z, ]+) \} from "@\/(app\/api\/[a-z/-]+\/route)";$/);
    assert.ok(match, `${path} must be a single re-export`);
    assert.equal(`${match[2]}.ts`, real);
    for (const method of match[1].split(", ")) assert.match(read(real), new RegExp(`export async function ${method}\\(request: Request\\)`), `${real} ${method}`);
  }
});

test("API-only entry wraps the unchanged production Worker in TeacherPortalApi / AdminPortalApi", () => {
  const entry = read("spikes/real-api/worker/entry.ts");
  assert.match(entry, /import productionWorker from "\.\.\/\.\.\/\.\.\/worker\/index";/);
  assert.match(entry, /export class TeacherPortalApi extends PortalEntrypoint \{\n  fetch\(request: Request\) \{ return handleForPortal\("TEACHER"/);
  assert.match(entry, /export class AdminPortalApi extends PortalEntrypoint \{\n  fetch\(request: Request\) \{ return handleForPortal\("ADMIN"/);
  assert.match(entry, /runWithPortal\(portal, \(\) => productionWorker\.fetch\(withoutPortalIdentityHeaders\(request\), env, ctx\)\)/);
  assert.match(entry, /error: "Use a portal entrypoint\." \}, \{ status: 404 \}/);
  assert.doesNotMatch(entry, /TeacherUpdates|scheduled/);
});

test("portal identity headers from a client are stripped; the real mutation-id header is preserved", () => {
  const source = read("spikes/real-api/worker/portal-context.ts");
  const pattern = new RegExp(source.match(/PORTAL_IDENTITY_HEADER = \/(.+)\/i;/)[1], "i");
  for (const name of ["x-brightpath-portal", "X-BrightPath-Portal", "x-brightpath-audience", "x-brightpath-actor", "x-brightpath-role", "x-brightpath-portal-override"]) assert.ok(pattern.test(name), name);
  for (const name of ["x-brightpath-mutation-id", "cookie", "origin", "x-brightpath-portalx"]) assert.ok(!pattern.test(name), name);
  assert.match(read("worker/index.ts"), /request\.headers\.get\("x-brightpath-mutation-id"\)/);
});

test("proof build configuration and harness are local-only and isolated from real deployments", () => {
  const config = jsonc("spikes/real-api/wrangler.jsonc");
  assert.equal(config.name, "brightpath-real-api-proof");
  assert.ok(![jsonc("wrangler.staging.jsonc").name, jsonc("wrangler.test.jsonc").name].includes(config.name));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  for (const key of ["routes", "route", "account_id", "hyperdrive", "d1_databases", "r2_buckets", "durable_objects", "migrations", "triggers", "vars", "secrets"]) assert.equal(config[key], undefined, key);
  const harness = read("spikes/real-api/tests/harness.mjs");
  assert.match(harness, /outboundService: \(request\) => \{ outbound\.push\(request\.url\); return new Response\("External network blocked/);
  assert.match(harness, /connectionString: `postgres:\/\/proof_app:proof-local-only@127\.0\.0\.1:\$\{PG_PORT\}\/proofdb`/);
  assert.doesNotMatch(harness, /supabase\.co|hyperdrive\.id|TEST_RUNTIME_SQL_SIGNING_KEY/i);
  const runner = read("spikes/real-api/scripts/run-proof.mjs");
  assert.doesNotMatch(runner, /"(deploy|publish|dev|--remote)"/);
  assert.equal(JSON.parse(read("package.json")).scripts["proof:real-api"], "node spikes/real-api/scripts/run-proof.mjs");
});

test("every /api/app action branch keeps a visible access check (inventory for the permission matrix)", () => {
  const run = spawnSync(process.execPath, [join(root, "spikes/real-api/scripts/action-inventory.mjs")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const rows = run.stdout.split("\n").filter((line) => line.startsWith("| `"));
  const source = read("app/api/app/route.ts");
  const post = source.slice(source.indexOf("export async function POST("));
  const labels = [...post.matchAll(/^ {6}case "([a-z_]+)":/gm)].map((match) => match[1]);
  assert.deepEqual(rows.map((row) => row.match(/^\| `([a-z_]+)`/)[1]), labels);
  for (const row of rows) assert.doesNotMatch(row, /no further check visible/, row);
  for (const action of ["add_teacher", "edit_teacher", "remove_teacher", "permanent_delete_teacher", "preview_permanent_delete_teacher", "reset_teacher_password"]) {
    assert.match(rows.find((row) => row.startsWith(`| \`${action}\``)), /MAIN_ADMIN only/, action);
  }
});
