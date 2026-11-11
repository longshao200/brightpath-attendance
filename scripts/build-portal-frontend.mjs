#!/usr/bin/env node
// Builds ONE portal frontend Worker (apps/teacher or apps/admin) independently with the
// pinned vinext/Vite stack (Phase 3B-2). Local build only; never deploys.
//   node scripts/build-portal-frontend.mjs teacher|admin
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const portal = process.argv[2];
if (!["teacher", "admin"].includes(portal)) { console.error("usage: build-portal-frontend.mjs teacher|admin"); process.exit(64); }
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const appRoot = join(repoRoot, "apps", portal);
rmSync(join(appRoot, "dist"), { recursive: true, force: true });
const result = spawnSync(join(repoRoot, "node_modules/.bin/vinext"), ["build"], { cwd: appRoot, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, timeout: 300_000 });
process.exit(result.status ?? 1);
