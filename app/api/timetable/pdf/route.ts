import { getDb, requireUser } from "@/lib/server-auth";
import { addTimetableDays, formatClock, positionTimetableOverlaps, timetableClassColorIndex, TIMETABLE_DAYS, timeToMinutes, visibleTimetableRange, type TimetableLesson } from "@/lib/timetable";

const PAGE_WIDTH = 842, PAGE_HEIGHT = 595, LEFT = 76, RIGHT = 24, TOP = 116, ROW_HEIGHT = 58;
function safe(value: unknown) { return String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1"); }
const PDF_CLASS_TONES = ["0.89 0.95 0.98", "0.89 0.97 0.95", "0.94 0.92 0.98", "1 0.95 0.84", "0.92 0.93 0.99", "0.90 0.97 0.92"];
function pdf(title: string, teacher: string, start: string, end: string, lessons: TimetableLesson[]) {
  const { start: first, end: last } = visibleTimetableRange(lessons);
  const width = PAGE_WIDTH - LEFT - RIGHT, commands: string[] = [];
  const text = (value: unknown, x: number, y: number, size = 8, bold = false) => commands.push(`BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${safe(value)}) Tj ET`);
  text("BrightPath Tuition Centre", 28, 566, 12, true); text(title, 28, 542, 17, true); text(`Teacher: ${teacher}`, 28, 523, 9); text(`Week: ${start} - ${end}`, 260, 523, 9);
  commands.push(`0.88 G ${LEFT} ${PAGE_HEIGHT - TOP} m ${LEFT + width} ${PAGE_HEIGHT - TOP} l S`);
  for (let minute = first; minute < last; minute += 60) { const x = LEFT + ((minute - first) / (last - first)) * width; const cellWidth = width * 60 / (last - first); commands.push(`0.88 G ${x} 73 m ${x} ${PAGE_HEIGHT - TOP + 42} l S`); text(formatClock(`${String(Math.floor(minute / 60)).padStart(2, "0")}:00`).replace(" ", ""), x + cellWidth / 2 - 13, PAGE_HEIGHT - TOP + 32, 6, true); text("to", x + cellWidth / 2 - 3, PAGE_HEIGHT - TOP + 23, 5); text(formatClock(`${String(Math.floor((minute + 60) / 60) % 24).padStart(2, "0")}:00`).replace(" ", ""), x + cellWidth / 2 - 13, PAGE_HEIGHT - TOP + 14, 6, true); }
  TIMETABLE_DAYS.forEach((day, index) => { const y = PAGE_HEIGHT - TOP - (index + 1) * ROW_HEIGHT; commands.push(`0.78 G 28 ${y} ${PAGE_WIDTH - 52} ${ROW_HEIGHT} re S`); text(day, 32, y + 34, 9, true); text(addTimetableDays(start, index).slice(8), 32, y + 20, 7); });
  for (let day = 0; day < 7; day++) {
    const dayLessons = positionTimetableOverlaps(lessons.filter((row) => row.date === addTimetableDays(start, day)));
    for (const lesson of dayLessons) {
      const x = LEFT + ((timeToMinutes(lesson.startTime) - first) / (last - first)) * width;
      const blockWidth = Math.max(18, ((timeToMinutes(lesson.endTime) - timeToMinutes(lesson.startTime)) / (last - first)) * width);
      const laneHeight = 44 / lesson.laneCount;
      const y = PAGE_HEIGHT - TOP - (day + 1) * ROW_HEIGHT + 7 + lesson.lane * laneHeight;
      const fill = lesson.status === "CANCELLED" ? "0.92 0.92 0.92" : PDF_CLASS_TONES[timetableClassColorIndex(lesson.classId, PDF_CLASS_TONES.length)];
      const type = lesson.status === "CANCELLED" ? "CANCELLED" : lesson.type;
      commands.push(`${fill} rg ${x} ${y} ${blockWidth} ${laneHeight - 1} re f 0.65 G ${x} ${y} ${blockWidth} ${laneHeight - 1} re S 0 g`);
      if (laneHeight >= 34) {
        text(lesson.className.slice(0, Math.max(5, Math.floor(blockWidth / 5))), x + 3, y + laneHeight - 9, 6, true);
        text(lesson.subject.slice(0, Math.max(5, Math.floor(blockWidth / 5))), x + 3, y + laneHeight - 18, 5);
        text(`${formatClock(lesson.startTime)}-${formatClock(lesson.endTime)}`.slice(0, Math.max(5, Math.floor(blockWidth / 4))), x + 3, y + 10, 5);
        text(type, x + 3, y + 3, 4, true);
      } else {
        text(`${lesson.className} / ${lesson.subject}`.slice(0, Math.max(5, Math.floor(blockWidth / 4))), x + 3, y + laneHeight - 8, 5, true);
        text(`${formatClock(lesson.startTime)}-${formatClock(lesson.endTime)} ${type}`.slice(0, Math.max(5, Math.floor(blockWidth / 3.5))), x + 3, y + 3, 4);
      }
    }
  }
  const stream = commands.join("\n"), objects = ["", "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [5 0 R] /Count 1 >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>", `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 6 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let output = "%PDF-1.4\n"; const offsets = [0]; for (let index = 1; index < objects.length; index++) { offsets[index] = output.length; output += `${index} 0 obj\n${objects[index]}\nendobj\n`; } const xref = output.length; output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`; for (let index = 1; index < objects.length; index++) output += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`; output += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`; return new TextEncoder().encode(output);
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request), body = await request.json() as Record<string, unknown>;
    const teacherId = String(body.teacherId ?? ""), weekStart = String(body.weekStart ?? ""), weekEnd = String(body.weekEnd ?? "");
    if (!teacherId || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || weekEnd !== addTimetableDays(weekStart, 6) || !Array.isArray(body.lessons)) return Response.json({ error: "Invalid timetable export." }, { status: 400 });
    if (user.role === "TEACHER" && teacherId !== String(user.teacherId)) return Response.json({ error: "Access denied." }, { status: 403 });
    const teacher = await getDb().prepare("SELECT english_name FROM teachers WHERE id=? AND status!='DISABLED'").bind(teacherId).first<{ english_name: string }>();
    if (!teacher) return Response.json({ error: "Teacher not found." }, { status: 404 });
    const lessons = (body.lessons as TimetableLesson[]).filter((row) => row.teacherId === teacherId && row.date >= weekStart && row.date <= weekEnd);
    return new Response(pdf(user.role === "MAIN_ADMIN" ? "Teacher Timetable" : "My Timetable", teacher.english_name, weekStart, weekEnd, lessons), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="brightpath-timetable-${weekStart}.pdf"`, "Cache-Control": "private, no-store" } });
  } catch (error) { if (error instanceof Response) return error; return Response.json({ error: "Unable to export timetable." }, { status: 500 }); }
}
