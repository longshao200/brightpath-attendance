import { getDb, requireUser } from "@/lib/server-auth";
import { addTimetableDays, type TimetableLesson } from "@/lib/timetable";
import { renderTimetablePdf } from "@/lib/timetable-pdf-layout.mjs";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request), body = await request.json() as Record<string, unknown>;
    const teacherId = String(body.teacherId ?? ""), weekStart = String(body.weekStart ?? ""), weekEnd = String(body.weekEnd ?? "");
    if (!teacherId || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || weekEnd !== addTimetableDays(weekStart, 6) || !Array.isArray(body.lessons)) return Response.json({ error: "Invalid timetable export." }, { status: 400 });
    if (user.role === "TEACHER" && teacherId !== String(user.teacherId)) return Response.json({ error: "Access denied." }, { status: 403 });
    const teacher = await getDb().prepare("SELECT english_name FROM teachers WHERE id=? AND status!='DISABLED'").bind(teacherId).first<{ english_name: string }>();
    if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
    const ownedLessons = (body.lessons as TimetableLesson[]).filter((row) => row.teacherId === teacherId && row.date >= weekStart && row.date <= weekEnd);
    const substituteLessons = (body.lessons as TimetableLesson[]).filter((row) => row.substituteTeacherId === teacherId && row.date >= weekStart && row.date <= weekEnd);
    const lessons = [...new Map([...ownedLessons, ...substituteLessons].map((row) => [row.key, row])).values()];
    return new Response(renderTimetablePdf(teacher.english_name, weekStart, weekEnd, lessons), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="brightpath-timetable-${weekStart}.pdf"`, "Cache-Control": "private, no-store" } });
  } catch (error) { if (error instanceof Response) return error; return Response.json({ error: "Unable to export timetable." }, { status: 500 }); }
}
