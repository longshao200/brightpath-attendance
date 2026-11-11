// TEST-ONLY probe (not a business route): shows what a route handler can see
// inside the API-only build — the trusted entrypoint portal, the request it
// received, and that cloudflare:workers waitUntil keeps work alive after the response.
import { waitUntil } from "cloudflare:workers";
import { currentPortal } from "../../../../worker/portal-context";

const completed = new Map<string, string>();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("waitUntil");
  if (token) waitUntil(new Promise<void>((resolve) => setTimeout(() => { completed.set(token, `done:${currentPortal() ?? "none"}`); resolve(); }, 150)));
  return Response.json({
    portal: currentPortal(),
    url: request.url,
    origin: request.headers.get("origin"),
    identityHeaders: [...request.headers.keys()].filter((name) => /^x-brightpath-/i.test(name)),
    mutationId: request.headers.get("x-brightpath-mutation-id"),
    waitUntilResult: url.searchParams.get("check") ? completed.get(url.searchParams.get("check")!) ?? null : undefined,
  });
}
