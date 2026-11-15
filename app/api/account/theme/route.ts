import { requireUser, getDb } from "@/lib/server-auth";
import { readAccountTheme, saveAccountTheme, preferenceStorageMissing } from "@/lib/account-theme";

export async function GET(request: Request) {
  const user = await requireUser(request);
  if (user instanceof Response) return user;
  return Response.json({ theme: await readAccountTheme(getDb(), user.id) }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  const user = await requireUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null);
  if (body?.theme !== "light" && body?.theme !== "dark") return Response.json({ error: "Choose Light or Dark mode." }, { status: 400 });
  try {
    await saveAccountTheme(getDb(), user.id, body.theme);
  } catch (error) {
    if (preferenceStorageMissing(error)) return Response.json({ error: "Appearance settings are not available yet. Please try again later." }, { status: 503 });
    throw error;
  }
  return Response.json({ theme: body.theme }, { headers: { "Cache-Control": "no-store" } });
}
