export type SharedApiBinding = { fetch(request: Request): Promise<Response> };
export function forwardToSharedApi(request: Request, api: SharedApiBinding, log?: Pick<Console, "error">): Promise<Response>;
