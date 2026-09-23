import { clearTeacherViewCookie, createTeacherViewCookie, getDb, requireUser } from "@/lib/server-auth";

export async function POST(request: Request) {
  const user = await requireUser(request);
  if (user.actorRole !== "MAIN_ADMIN" || user.viewingAsTeacher) return Response.json({ error: "Main Admin access required." }, { status: 403 });
  const body = await request.json().catch(() => ({})) as { teacherId?: unknown };
  const teacherId = typeof body.teacherId === "string" ? body.teacherId : "";
  const teacher = await getDb().prepare("SELECT id, english_name FROM teachers WHERE id=? AND status='ACTIVE' LIMIT 1").bind(teacherId).first<Record<string, unknown>>();
  if (!teacher) return Response.json({ error: "Active Teacher not found." }, { status: 404 });
  return Response.json(
    { ok: true, teacher: { id: String(teacher.id), name: String(teacher.english_name) } },
    { headers: { "Set-Cookie": await createTeacherViewCookie(request, teacherId), "Cache-Control": "private, no-store" } },
  );
}

export async function DELETE(request: Request) {
  const user = await requireUser(request);
  if (user.actorRole !== "MAIN_ADMIN") return Response.json({ error: "Main Admin access required." }, { status: 403 });
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearTeacherViewCookie(), "Cache-Control": "private, no-store" } });
}
