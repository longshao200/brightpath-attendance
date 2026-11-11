// Adds WorkerEntrypoint to the repository's module-scoped "cloudflare:workers" shim
// (types/cloudflare-runtime.d.ts), which does not declare it.
declare module "cloudflare:workers" {
  export const WorkerEntrypoint: typeof import("@cloudflare/workers-types/index.ts").CloudflareWorkersModule.WorkerEntrypoint;
}
