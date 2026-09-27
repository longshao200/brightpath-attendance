import { getDb, requireUser } from "@/lib/server-auth";
import { addTimetableDays, formatClock, timetableClassColorIndex, TIMETABLE_DAYS, timeToMinutes, visibleTimetableRange, type TimetableLesson } from "@/lib/timetable";

// A4 landscape in PDF points. The export paginates rather than reducing type below readable print sizes.
const PAGE_WIDTH = 842, PAGE_HEIGHT = 595, PAGE_MARGIN = 22, DAY_WIDTH = 58;
const CONTENT_TOP = 478, CONTENT_BOTTOM = 28, HOUR_HEADER_HEIGHT = 38;
const LESSON_HEIGHT = 61, LESSON_GAP = 4, EMPTY_ROW_HEIGHT = 42, MIN_BLOCK_WIDTH = 104;
function safe(value: unknown) { return String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1"); }
const PDF_CLASS_TONES = ["0.89 0.95 0.98", "0.89 0.97 0.95", "0.94 0.92 0.98", "1 0.95 0.84", "0.92 0.93 0.99", "0.90 0.97 0.92"];
type PdfBlock = TimetableLesson & { x: number; width: number; lane: number };
type PdfDay = { index: number; blocks: PdfBlock[]; height: number };

function pdf(teacher: string, start: string, end: string, lessons: TimetableLesson[]) {
  const { start: first, end: last } = visibleTimetableRange(lessons);
  const timelineLeft = PAGE_MARGIN + DAY_WIDTH;
  const timelineWidth = PAGE_WIDTH - timelineLeft - PAGE_MARGIN;
  const minuteWidth = timelineWidth / Math.max(60, last - first);
  const days: PdfDay[] = TIMETABLE_DAYS.map((_, index) => {
    const positioned: PdfBlock[] = [];
    const laneEnds: number[] = [];
    const rows = lessons.filter((row) => row.date === addTimetableDays(start, index)).sort((a,b)=>timeToMinutes(a.startTime)-timeToMinutes(b.startTime));
    for (const lesson of rows) {
      const x = timelineLeft + (timeToMinutes(lesson.startTime) - first) * minuteWidth;
      const naturalWidth = (timeToMinutes(lesson.endTime) - timeToMinutes(lesson.startTime)) * minuteWidth;
      const width = Math.min(timelineLeft + timelineWidth - x, Math.max(MIN_BLOCK_WIDTH, naturalWidth));
      let lane = laneEnds.findIndex((right) => right + LESSON_GAP <= x);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = x + width;
      positioned.push({ ...lesson, x, width, lane });
    }
    return { index, blocks: positioned, height: positioned.length ? Math.max(1, laneEnds.length) * (LESSON_HEIGHT + LESSON_GAP) + LESSON_GAP : EMPTY_ROW_HEIGHT };
  });
  const availableHeight = CONTENT_TOP - CONTENT_BOTTOM - HOUR_HEADER_HEIGHT;
  const pageDays: PdfDay[][] = [];
  let group: PdfDay[] = [], used = 0;
  for (const day of days) {
    if (group.length && used + day.height > availableHeight) { pageDays.push(group); group = []; used = 0; }
    group.push(day); used += day.height;
  }
  if (group.length) pageDays.push(group);

  const streams = pageDays.map((shownDays, pageIndex) => {
    const commands: string[] = ["0 g 0 G"];
    const text = (value: unknown, x: number, y: number, size = 9, bold = false) => commands.push(`BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${safe(value)}) Tj ET`);
    text("BrightPath Tuition Centre", PAGE_MARGIN, 574, 11, true);
    text("Weekly Timetable", PAGE_MARGIN, 552, 17, true);
    text(`Teacher: ${teacher}`, PAGE_MARGIN, 532, 10);
    text(`Week: ${start} - ${end}`, 276, 532, 10);
    if (pageDays.length > 1) text(`Page ${pageIndex + 1} of ${pageDays.length}`, 740, 532, 9, true);
    commands.push(`0.94 g ${PAGE_MARGIN} ${CONTENT_TOP} ${DAY_WIDTH} ${HOUR_HEADER_HEIGHT} re f`);
    text("Day", PAGE_MARGIN + 8, CONTENT_TOP + 14, 8, true);
    for (let minute = first; minute < last; minute += 60) {
      const x = timelineLeft + (minute - first) * minuteWidth;
      commands.push(`0.97 g ${x} ${CONTENT_TOP} ${Math.min(60 * minuteWidth, timelineLeft + timelineWidth - x)} ${HOUR_HEADER_HEIGHT} re f 0.62 G ${x} ${CONTENT_BOTTOM} m ${x} ${CONTENT_TOP + HOUR_HEADER_HEIGHT} l S`);
      text(formatClock(`${String(Math.floor(minute / 60)).padStart(2,"0")}:00`), x + 4, CONTENT_TOP + 14, 8, true);
      if (minute + 30 < last) { const halfX=x+30*minuteWidth; commands.push(`0.86 G ${halfX} ${CONTENT_BOTTOM} m ${halfX} ${CONTENT_TOP} l S`); }
    }
    commands.push(`0.58 G ${PAGE_MARGIN} ${CONTENT_TOP} ${PAGE_WIDTH-PAGE_MARGIN*2} ${HOUR_HEADER_HEIGHT} re S`);
    let rowTop = CONTENT_TOP;
    for (const day of shownDays) {
      const rowBottom = rowTop - day.height;
      commands.push(`0.975 g ${PAGE_MARGIN} ${rowBottom} ${DAY_WIDTH} ${day.height} re f 0.58 G ${PAGE_MARGIN} ${rowBottom} ${PAGE_WIDTH-PAGE_MARGIN*2} ${day.height} re S`);
      text(TIMETABLE_DAYS[day.index], PAGE_MARGIN + 8, rowTop - 20, 10, true);
      text(addTimetableDays(start, day.index).slice(8), PAGE_MARGIN + 8, rowTop - 34, 8);
      for (const lesson of day.blocks) {
        const y = rowTop - (lesson.lane + 1) * (LESSON_HEIGHT + LESSON_GAP);
        const fill = lesson.status === "CANCELLED" ? "0.92 0.92 0.92" : PDF_CLASS_TONES[timetableClassColorIndex(lesson.classId, PDF_CLASS_TONES.length)];
        const badge = [lesson.status === "CANCELLED" ? "CANCELLED" : lesson.type, lesson.isSubstitute ? "SUBSTITUTE" : ""].filter(Boolean).join(" / ");
        commands.push(`${fill} rg ${lesson.x} ${y} ${lesson.width} ${LESSON_HEIGHT} re f 0.42 G ${lesson.x} ${y} ${lesson.width} ${LESSON_HEIGHT} re S 0 g`);
        const chars = Math.max(8, Math.floor((lesson.width - 8) / 5.3));
        text(lesson.className.slice(0, chars), lesson.x + 5, y + 47, 9, true);
        text(lesson.subject.slice(0, chars), lesson.x + 5, y + 35, 8, true);
        text(`${formatClock(lesson.startTime)}-${formatClock(lesson.endTime)}`.slice(0, chars), lesson.x + 5, y + 23, 7.5);
        text(String(lesson.platform ?? "Other").slice(0, chars), lesson.x + 5, y + 11, 7);
        if (badge && lesson.width >= 142) text(badge.slice(0, Math.floor((lesson.width-8)/4.6)), lesson.x + 5, y + 3, 5.5, true);
      }
      rowTop = rowBottom;
    }
    return commands.join("\n");
  });
  const objects: string[] = ["", "<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"];
  const pageIds: number[] = [];
  for (const stream of streams) {
    const pageId=objects.length, contentId=pageId+1; pageIds.push(pageId);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objects[2]=`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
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
    const ownedLessons = (body.lessons as TimetableLesson[]).filter((row) => row.teacherId === teacherId && row.date >= weekStart && row.date <= weekEnd);
    const substituteLessons = (body.lessons as TimetableLesson[]).filter((row) => row.substituteTeacherId === teacherId && row.date >= weekStart && row.date <= weekEnd);
    const lessons = [...new Map([...ownedLessons, ...substituteLessons].map((row) => [row.key, row])).values()];
    return new Response(pdf(teacher.english_name, weekStart, weekEnd, lessons), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="brightpath-timetable-${weekStart}.pdf"`, "Cache-Control": "private, no-store" } });
  } catch (error) { if (error instanceof Response) return error; return Response.json({ error: "Unable to export timetable." }, { status: 500 }); }
}
