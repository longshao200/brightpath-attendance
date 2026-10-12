// Module-scoped Workers types avoid replacing the browser DOM globals.
declare module "cloudflare:workers" {
  export const DurableObject: typeof import("@cloudflare/workers-types/index.ts").CloudflareWorkersModule.DurableObject;
  export const env: Record<string, unknown>;
  export const waitUntil: typeof import("@cloudflare/workers-types/index.ts").CloudflareWorkersModule.waitUntil;
}
