import { createOauthState, googleConfig, GOOGLE_CALENDAR_SCOPES } from "@/lib/google-calendar-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const config = googleConfig();
    const state = await createOauthState(request);
    const authorization = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authorization.searchParams.set("client_id", config.clientId);
    authorization.searchParams.set("redirect_uri", config.redirectUri);
    authorization.searchParams.set("response_type", "code");
    authorization.searchParams.set("scope", GOOGLE_CALENDAR_SCOPES.join(" "));
    authorization.searchParams.set("state", state);
    authorization.searchParams.set("access_type", "offline");
    authorization.searchParams.set("prompt", "consent");
    authorization.searchParams.set("include_granted_scopes", "true");
    return Response.redirect(authorization.toString(), 302);
  } catch (error) {
    if (error instanceof Response) return error;
    const message = error instanceof Error && error.message.startsWith("Google Calendar is not configured")
      ? error.message
      : "Unable to start Google Calendar connection. Please try again.";
    return Response.json({ error: message }, { status: 503 });
  }
}
