import { env } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import { revealZoomPassword, zoomLoginStorageMissing, ZoomLoginError } from "@/lib/zoom-account-logins";

const NO_STORE = { "Cache-Control": "private, no-store" };

// POST so the password is never in a URL, browser history or a cache. The
// permission check runs here on every request, not in the page.
export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json().catch(() => null);
    const viewer = user.role === "MAIN_ADMIN" && user.actorRole === "MAIN_ADMIN"
      ? { kind: "MAIN_ADMIN" as const, accountId: user.id }
      : user.teacherId ? { kind: "TEACHER" as const, accountId: user.id, teacherId: user.teacherId } : null;
    if (!viewer) return Response.json({ error: "You do not have access to this Zoom account." }, { status: 403, headers: NO_STORE });
    const secret = (env as unknown as { ZOOM_CREDENTIAL_ENCRYPTION_KEY?: string }).ZOOM_CREDENTIAL_ENCRYPTION_KEY;
    const password = await revealZoomPassword(getDb(), secret, viewer, body?.accountKey);
    return Response.json({ password }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof ZoomLoginError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    if (zoomLoginStorageMissing(error)) return Response.json({ error: "Zoom login details are not available yet.", code: "ZOOM_LOGIN_STORAGE_MISSING" }, { status: 503, headers: NO_STORE });
    console.error("zoom-account-logins reveal", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Unable to show this password." }, { status: 500, headers: NO_STORE });
  }
}
