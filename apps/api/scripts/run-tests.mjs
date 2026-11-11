#!/usr/bin/env node
// Shared API Worker (Phase 3B-1A) local validation. LOCAL ONLY: builds the unchanged
// legacy app (root `npm run build`) and the independent API app (apps/api), then runs
// the golden comparison and runtime tests (one file at a time: each owns the same
// throwaway local PostgreSQL port and runtime directory).
// No wrangler dev/deploy, no --remote, no real database, provider or Cloudflare resource.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(apiRoot, "../..");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
const step = (label, command, args, cwd) => {
  const started = Date.now();
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  console.log(`${label}: exit ${result.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (result.status !== 0) process.exit(result.status ?? 1);
};
if (!process.argv.includes("--skip-build")) {
  step("legacy build (npm run build)", "npm", ["run", "build"], repoRoot);
  step("Shared API build (apps/api)", process.execPath, [join(repoRoot, "scripts/build-shared-api.mjs")], repoRoot);
}
step("Shared API tests", process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=spec", join(apiRoot, "tests/golden.test.mjs"), join(apiRoot, "tests/runtime.test.mjs"), join(apiRoot, "tests/audience.test.mjs")], repoRoot);
