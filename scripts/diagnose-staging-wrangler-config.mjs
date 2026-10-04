import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const CONFIG_PATH = "wrangler.staging.jsonc";
const EXPECTED = {
  worker: "brightpath-attendance-staging",
  binding: "SYSTEM_BACKUPS",
  bucket: "brightpath-system-backups-staging",
};

const config = JSON.parse(await readFile(new URL(`../${CONFIG_PATH}`, import.meta.url), "utf8"));
const r2 = Array.isArray(config.r2_buckets) ? config.r2_buckets : [];
const backup = r2.find((entry) => entry?.binding === EXPECTED.binding);

if (config.name !== EXPECTED.worker || r2.length !== 1 || backup?.bucket_name !== EXPECTED.bucket) {
  console.error("staging_wrangler_config_invalid", {
    configPath: CONFIG_PATH,
    workerNameMatches: config.name === EXPECTED.worker,
    r2BindingCount: r2.length,
    backupBindingPresent: Boolean(backup),
    backupBucketMatches: backup?.bucket_name === EXPECTED.bucket,
  });
  process.exitCode = 1;
} else {
  console.log("staging_wrangler_config", {
    wranglerVersion: require("wrangler/package.json").version,
    configPath: CONFIG_PATH,
    workerName: config.name,
    r2Binding: backup.binding,
    r2Bucket: backup.bucket_name,
  });
}
