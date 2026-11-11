// TEST-ONLY Phase 3A API-only Worker entry. LOCAL ONLY — never deployed.
// The unchanged production Worker module (worker/index.ts) supplies the real
// request middleware (/api/updates handling, update capture, post-commit
// publication via ctx.waitUntil) around vinext's app router. In this build the
// app router contains ONLY the selected real app/api route handlers.
import { WorkerEntrypoint } from "cloudflare:workers";
import productionWorker from "../../../worker/index";
import { runWithPortal, withoutPortalIdentityHeaders, type PortalAudience } from "./portal-context";

type ProductionEnv = Parameters<typeof productionWorker.fetch>[1];
type ProductionContext = Parameters<typeof productionWorker.fetch>[2];
// The root type-check uses DOM Request/Response; WorkerEntrypoint is typed with the
// Workers runtime's own Request/Response. At runtime they are the same objects.
const PortalEntrypoint = WorkerEntrypoint as unknown as new (ctx: unknown, env: ProductionEnv) => { env: ProductionEnv; ctx: ProductionContext };

function handleForPortal(portal: PortalAudience, request: Request, env: ProductionEnv, ctx: ProductionContext) {
  return runWithPortal(portal, () => productionWorker.fetch(withoutPortalIdentityHeaders(request), env, ctx));
}

/** Bound by the Teacher portal: services[].entrypoint = "TeacherPortalApi". */
export class TeacherPortalApi extends PortalEntrypoint {
  fetch(request: Request) { return handleForPortal("TEACHER", request, this.env, this.ctx); }
}

/** Bound by the Main Admin portal: services[].entrypoint = "AdminPortalApi". */
export class AdminPortalApi extends PortalEntrypoint {
  fetch(request: Request) { return handleForPortal("ADMIN", request, this.env, this.ctx); }
}

/** The default export is not a portal: no public route may reach the API. */
const noPublicApi = {
  fetch() {
    return Response.json({ error: "Use a portal entrypoint." }, { status: 404 });
  },
};

export default noPublicApi;
