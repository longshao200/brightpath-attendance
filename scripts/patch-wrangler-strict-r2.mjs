import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Wrangler's `deploy --strict` rebuilds remote bindings with optional keys set to
// undefined (R2 jurisdiction, Durable Object script_name/environment). The local
// config omits those keys, so the diff reports an empty conflict and aborts.
// Wrapping the rebuilt objects in Wrangler's own omitUndefined removes the noise.
export const PATCHES = [
  {
    name: "R2",
    original: `          configObj.r2_buckets = [
            ...configObj.r2_buckets ?? [],
            {
              binding: binding.name,
              bucket_name: binding.bucket_name,
              jurisdiction: binding.jurisdiction
            }
          ];`,
    patched: `          configObj.r2_buckets = [
            ...configObj.r2_buckets ?? [],
            omitUndefined({
              binding: binding.name,
              bucket_name: binding.bucket_name,
              jurisdiction: binding.jurisdiction
            })
          ];`
  },
  {
    name: "Durable Object",
    original: `          configObj.durable_objects = {
            bindings: [
              ...configObj.durable_objects?.bindings ?? [],
              {
                name: binding.name,
                class_name: binding.class_name,
                script_name: binding.script_name,
                environment: binding.environment
              }
            ]
          };`,
    patched: `          configObj.durable_objects = {
            bindings: [
              ...configObj.durable_objects?.bindings ?? [],
              omitUndefined({
                name: binding.name,
                class_name: binding.class_name,
                script_name: binding.script_name,
                environment: binding.environment
              })
            ]
          };`
  }
];

const count = (source, needle) => source.split(needle).length - 1;

export function applyPatches(source) {
  let output = source;
  const messages = [];
  for (const { name, original, patched } of PATCHES) {
    const originalCount = count(output, original);
    const patchedCount = count(output, patched);
    if (patchedCount === 1 && originalCount === 0) {
      messages.push(`Wrangler strict ${name} normalization patch already applied.`);
    } else if (originalCount === 1 && patchedCount === 0) {
      output = output.replace(original, patched);
      messages.push(`Applied Wrangler strict ${name} normalization patch.`);
    } else {
      throw new Error(`wrangler_strict_patch_target_unexpected:${name}:${originalCount}:${patchedCount}`);
    }
  }
  return { output, messages };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const require = createRequire(import.meta.url);
  const bundlePath = join(dirname(require.resolve("wrangler/package.json")), "wrangler-dist/cli.js");
  const source = await readFile(bundlePath, "utf8");
  const { output, messages } = applyPatches(source);
  if (output !== source) await writeFile(bundlePath, output);
  for (const message of messages) console.log(message);
}
