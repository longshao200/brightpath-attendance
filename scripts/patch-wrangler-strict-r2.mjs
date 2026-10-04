import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const bundlePath = join(dirname(require.resolve("wrangler/package.json")), "wrangler-dist/cli.js");
const source = await readFile(bundlePath, "utf8");
const original = `          configObj.r2_buckets = [
            ...configObj.r2_buckets ?? [],
            {
              binding: binding.name,
              bucket_name: binding.bucket_name,
              jurisdiction: binding.jurisdiction
            }
          ];`;
const patched = `          configObj.r2_buckets = [
            ...configObj.r2_buckets ?? [],
            omitUndefined({
              binding: binding.name,
              bucket_name: binding.bucket_name,
              jurisdiction: binding.jurisdiction
            })
          ];`;
const originalCount = source.split(original).length - 1;
const patchedCount = source.split(patched).length - 1;

if (patchedCount === 1 && originalCount === 0) {
  console.log("Wrangler strict R2 normalization patch already applied.");
} else if (originalCount === 1 && patchedCount === 0) {
  await writeFile(bundlePath, source.replace(original, patched));
  console.log("Applied Wrangler strict R2 normalization patch.");
} else {
  throw new Error(`wrangler_strict_r2_patch_target_unexpected:${originalCount}:${patchedCount}`);
}
