import { getZoomAccessToken, listZoomUsers, ZOOM_ACCOUNT_1, ZoomApiError } from "@/lib/zoom-api";
import { requireUser } from "@/lib/server-auth";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can select a Zoom host." }, { status: 403 });
    const users = (await listZoomUsers(ZOOM_ACCOUNT_1, await getZoomAccessToken(ZOOM_ACCOUNT_1))).data.users;
    return Response.json({ hosts: users.map(({ id, display_name, first_name, last_name, email }) => ({ id, name: display_name || `${first_name ?? ""} ${last_name ?? ""}`.trim() || email || "Zoom host", email: email ?? null })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof ZoomApiError ? "Zoom hosts could not be loaded." : "Unable to load Zoom hosts." }, { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}
