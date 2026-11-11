#!/usr/bin/env node
// Builds the independent Shared API Worker (apps/api) with the pinned vinext/Vite stack.
// Local build only; there is no deploy configuration for this Worker in this phase.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const apiRoot = join(repoRoot, "apps/api");
rmSync(join(apiRoot, "dist"), { recursive: true, force: true });
const result = spawnSync(join(repoRoot, "node_modules/.bin/vinext"), ["build"], { cwd: apiRoot, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, timeout: 300_000 });
process.exit(result.status ?? 1);
