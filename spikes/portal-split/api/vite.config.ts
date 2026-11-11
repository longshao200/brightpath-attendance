// TEST-ONLY: the shared API Worker is built with the existing Vite 8 +
// @cloudflare/vite-plugin stack (no vinext: it serves no pages).
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [cloudflare({ configPath: "./wrangler.jsonc", inspectorPort: false })],
  build: { outDir: "dist" },
});
