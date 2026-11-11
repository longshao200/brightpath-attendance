// TEST-ONLY Phase 3A: API-only vinext build of selected REAL app/api handlers.
// Same pinned stack as the main app (vinext + Vite 8 + @cloudflare/vite-plugin).
import { fileURLToPath } from "node:url";
import vinext from "vinext";
import { defineConfig } from "vite";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig(async () => {
  const { cloudflare } = await import("@cloudflare/vite-plugin");
  return {
    // The real handlers import "@/lib/..." exactly as in the main app.
    resolve: { alias: [{ find: /^@\//, replacement: repoRoot }] },
    plugins: [
      vinext(),
      cloudflare({ configPath: "./wrangler.jsonc", viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] }, inspectorPort: false }),
    ],
  };
});
