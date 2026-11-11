// TEST-ONLY independent Main Admin portal build (Phase 2A spike).
// Same pinned stack as the main app: vinext + Vite 8 + @cloudflare/vite-plugin.
import vinext from "vinext";
import { defineConfig } from "vite";

export default defineConfig(async () => {
  const { cloudflare } = await import("@cloudflare/vite-plugin");
  return {
    plugins: [
      vinext(),
      cloudflare({ configPath: "./wrangler.jsonc", viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] }, inspectorPort: false }),
    ],
  };
});
