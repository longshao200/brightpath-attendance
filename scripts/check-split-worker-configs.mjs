#!/usr/bin/env node
// Phase 3B-2: validates the three split-Worker STAGING configs with the project's own
// (top-level) Wrangler using `wrangler deploy --dry-run`: the config is parsed and the
// upload is assembled locally from the existing build output, then Wrangler exits.
// Nothing is uploaded, deployed, created or changed. Run after the three builds:
//   npm run build:shared-api && npm run build:teacher-frontend && npm run build:admin-frontend
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const configs = ["apps/api/wrangler.staging.jsonc", "apps/teacher/wrangler.staging.jsonc", "apps/admin/wrangler.staging.jsonc"];
let failed = 0;
for (const config of configs) {
  const outdir = mkdtempSync(join(tmpdir(), "brightpath-dry-run-"));
  const result = spawnSync(join(repoRoot, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--config", config, "--outdir", outdir], { cwd: repoRoot, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, timeout: 180_000 });
  rmSync(outdir, { recursive: true, force: true });
  const output = `${result.stdout}\n${result.stderr}`;
  const ok = result.status === 0 && output.includes("--dry-run: exiting now.");
  if (!ok) failed += 1;
  console.log(JSON.stringify({ config, dryRun: ok ? "PASS" : "FAIL", exit: result.status }));
  if (!ok) console.error(output.split("\n").filter((line) => /ERROR|✘|error/i.test(line)).slice(0, 10).join("\n"));
}
process.exit(failed ? 1 : 0);
