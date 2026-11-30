import { getZoomAccessToken, resolveZoomMeetingHost, ZOOM_ACCOUNT_1, ZoomApiError, ZoomHostConfigurationError } from "@/lib/zoom-api";
import { requireUser } from "@/lib/server-auth";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") return Response.json({ error: "Only the Main Admin can select a Zoom host." }, { status: 403 });
    const { host } = await resolveZoomMeetingHost(ZOOM_ACCOUNT_1, await getZoomAccessToken(ZOOM_ACCOUNT_1));
    return Response.json({ hosts: [host].map(({ id, display_name, first_name, last_name, email }) => ({ id, name: display_name || `${first_name ?? ""} ${last_name ?? ""}`.trim() || email || "Zoom host", email: email ?? null })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof ZoomHostConfigurationError) return Response.json({ error: error.message }, { status: 503 });
    return Response.json({ error: error instanceof ZoomApiError ? "Zoom hosts could not be loaded." : "Unable to load Zoom hosts." }, { status: error instanceof ZoomApiError ? 502 : 500 });
  }
}
