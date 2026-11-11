#!/usr/bin/env node
// TEST-ONLY Phase 3A runner. LOCAL ONLY: builds the API-only Worker with the pinned
// vinext/Vite/Cloudflare-plugin stack, then runs the Miniflare proof tests.
// No wrangler dev/deploy, no --remote, no real database, no provider calls.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const proofRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(proofRoot, "../..");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };

rmSync(join(proofRoot, "dist"), { recursive: true, force: true });
const started = Date.now();
const build = spawnSync(join(repoRoot, "node_modules/.bin/vinext"), ["build"], { cwd: proofRoot, env, encoding: "utf8", timeout: 300_000 });
const routes = (build.stdout ?? "").split("\n").filter((line) => line.includes("λ /api"));
console.log(`API-only vinext build: exit ${build.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(routes.join("\n"));
if (build.status !== 0) { console.error(build.stdout, build.stderr); process.exit(1); }

const tests = spawnSync(process.execPath, ["--test", "--test-reporter=spec", join(proofRoot, "tests/real-api.test.mjs")], { cwd: repoRoot, env, stdio: "inherit" });
console.log(`Evidence: ${join(proofRoot, ".proof-runtime/real-api-evidence.json")}`);
process.exit(tests.status ?? 1);
