// Shared vinext/Vite configuration for the Teacher and Admin portal FRONTEND Workers
// (Phase 3B-2). Same pinned stack as the main app and the Shared API Worker. Each portal
// app builds independently from its own directory into its own dist/.
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import vinext from "vinext";
import tailwindcss from "@tailwindcss/postcss";
import type { UserConfig } from "vite";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export async function portalFrontendConfig(): Promise<UserConfig> {
  const { cloudflare } = await import("@cloudflare/vite-plugin");
  return {
    // The pages import "@/components/..." / "@/lib/..." exactly as in the main app.
    resolve: { alias: [{ find: /^@\//, replacement: repoRoot }] },
    // Same static files (favicon, pdf-cmaps, ...) as the main app.
    publicDir: join(repoRoot, "public"),
    // Tailwind scans the shared repository sources, not only the portal app directory.
    css: { postcss: { plugins: [tailwindcss({ base: repoRoot })] } },
    plugins: [
      vinext(),
      cloudflare({ configPath: "./wrangler.jsonc", viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] }, inspectorPort: false }),
    ],
  };
}
