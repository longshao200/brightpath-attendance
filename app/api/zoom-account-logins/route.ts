import { env } from "cloudflare:workers";
import { getDb, requireUser, type AppUser } from "@/lib/server-auth";
import { listZoomLoginsForAdmin, listZoomLoginsForTeacher, removeZoomLogin, saveZoomLogin, zoomLoginStorageMissing, ZoomLoginError } from "@/lib/zoom-account-logins";

const NO_STORE = { "Cache-Control": "private, no-store" };
const encryptionKey = () => (env as unknown as { ZOOM_CREDENTIAL_ENCRYPTION_KEY?: string }).ZOOM_CREDENTIAL_ENCRYPTION_KEY;
const isMainAdmin = (user: AppUser) => user.role === "MAIN_ADMIN" && user.actorRole === "MAIN_ADMIN";

function failure(error: unknown) {
  if (error instanceof Response) return error;
  if (error instanceof ZoomLoginError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
  if (zoomLoginStorageMissing(error)) return Response.json({ error: "Zoom login details are not available yet. The database update has not been applied.", code: "ZOOM_LOGIN_STORAGE_MISSING" }, { status: 503, headers: NO_STORE });
  console.error("zoom-account-logins", error instanceof Error ? error.message : "unknown error");
  return Response.json({ error: "Unable to load Zoom login details." }, { status: 500, headers: NO_STORE });
}

// Main Admin: every account plus the Teacher list. Teacher (or Enter Teacher
// View): only the accounts ticked for that Teacher. Never returns passwords.
export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (isMainAdmin(user)) return Response.json({ role: "MAIN_ADMIN", ...(await listZoomLoginsForAdmin(getDb())) }, { headers: NO_STORE });
    if (!user.teacherId) return Response.json({ error: "Sign in as a Teacher to see Zoom accounts." }, { status: 403, headers: NO_STORE });
    return Response.json({ role: "TEACHER", accounts: await listZoomLoginsForTeacher(getDb(), user.teacherId) }, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isMainAdmin(user)) return Response.json({ error: "Only the Main Admin can change Zoom login details." }, { status: 403, headers: NO_STORE });
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return Response.json({ error: "Invalid request." }, { status: 400, headers: NO_STORE });
    await saveZoomLogin(getDb(), encryptionKey(), user.id, body);
    return Response.json({ ok: true, ...(await listZoomLoginsForAdmin(getDb())) }, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    if (!isMainAdmin(user)) return Response.json({ error: "Only the Main Admin can change Zoom login details." }, { status: 403, headers: NO_STORE });
    await removeZoomLogin(getDb(), user.id, new URL(request.url).searchParams.get("account"));
    return Response.json({ ok: true, ...(await listZoomLoginsForAdmin(getDb())) }, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}
