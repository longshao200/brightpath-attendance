import { getDb, requireUser } from "@/lib/server-auth";
import { addTimetableDays, formatClock, timetableClassColorIndex, type TimetableLesson } from "@/lib/timetable";
import { buildPdfDays, paginatePdfDays, pdfVisibleRange, PDF_LAYOUT } from "@/lib/timetable-pdf-layout.mjs";

const { pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT, pageMargin: PAGE_MARGIN, dayWidth: DAY_WIDTH, contentTop: CONTENT_TOP, contentBottom: CONTENT_BOTTOM, hourHeaderHeight: HOUR_HEADER_HEIGHT, laneHeight: LANE_HEIGHT, rowPadding: ROW_PADDING } = PDF_LAYOUT;
const PDF_CLASS_TONES = ["0.89 0.95 0.98", "0.89 0.97 0.95", "0.94 0.92 0.98", "1 0.95 0.84", "0.92 0.93 0.99", "0.90 0.97 0.92"];

// UniGB-UCS2-H preserves the authoritative Unicode subject instead of replacing non-ASCII glyphs with "?".
function pdfHex(value: unknown) {
  const bytes: number[] = [0xfe, 0xff];
  for (const character of String(value ?? "")) {
    const point = character.codePointAt(0) ?? 0x20;
    if (point <= 0xffff) bytes.push(point >> 8, point & 0xff);
    else { const adjusted=point-0x10000, high=0xd800+(adjusted>>10), low=0xdc00+(adjusted&0x3ff); bytes.push(high>>8,high&0xff,low>>8,low&0xff); }
  }
  return bytes.map((byte)=>byte.toString(16).padStart(2,"0")).join("");
}

function pdf(teacher: string, start: string, end: string, lessons: TimetableLesson[]) {
  const { start: first, end: last } = pdfVisibleRange(lessons);
  const timelineLeft = PAGE_MARGIN + DAY_WIDTH;
  const timelineWidth = PAGE_WIDTH - timelineLeft - PAGE_MARGIN;
  const days = buildPdfDays(lessons, start, first, last, timelineLeft, timelineWidth);
  const availableHeight = CONTENT_TOP - CONTENT_BOTTOM;
  const pageDays = paginatePdfDays(days, availableHeight);
  const streams = pageDays.map((shownDays, pageIndex) => {
    const commands: string[] = ["0 g 0 G"];
    const text = (value: unknown, x: number, y: number, size = 8, bold = false) => commands.push(`BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm <${pdfHex(value)}> Tj ET`);
    text("BrightPath Tuition Centre", PAGE_MARGIN, 574, 10, true);
    text("Weekly Timetable", PAGE_MARGIN, 552, 15, true);
    text(`Teacher: ${teacher}`, PAGE_MARGIN, 532, 9);
    text(`Week: ${start} - ${end}`, 276, 532, 9);
    if (pageDays.length > 1) text(`Page ${pageIndex + 1} of ${pageDays.length}`, 742, 532, 8, true);
    commands.push(`0.94 g ${PAGE_MARGIN} ${CONTENT_TOP} ${DAY_WIDTH} ${HOUR_HEADER_HEIGHT} re f`);
    text("Day", PAGE_MARGIN + 8, CONTENT_TOP + 14, 8, true);
    const minuteWidth = timelineWidth / (last - first);
    for (let minute = first; minute <= last; minute += 60) {
      const x = Math.min(timelineLeft + timelineWidth, timelineLeft + (minute - first) * minuteWidth);
      commands.push(`0.55 G ${x.toFixed(2)} ${CONTENT_BOTTOM} m ${x.toFixed(2)} ${CONTENT_TOP + HOUR_HEADER_HEIGHT} l S`);
      if (minute < last) text(formatClock(`${String(Math.floor(minute / 60) % 24).padStart(2,"0")}:00`), x + 3, CONTENT_TOP + 14, 7, true);
      if (minute + 30 < last) { const halfX=x+30*minuteWidth; commands.push(`0.84 G ${halfX.toFixed(2)} ${CONTENT_BOTTOM} m ${halfX.toFixed(2)} ${CONTENT_TOP} l S`); }
    }
    commands.push(`0.55 G ${PAGE_MARGIN} ${CONTENT_TOP} ${PAGE_WIDTH-PAGE_MARGIN*2} ${HOUR_HEADER_HEIGHT} re S`);
    let rowTop = CONTENT_TOP;
    for (const day of shownDays) {
      const rowBottom = Math.max(CONTENT_BOTTOM, rowTop - day.height);
      const rowHeight = rowTop - rowBottom;
      commands.push(`0.975 g ${PAGE_MARGIN} ${rowBottom.toFixed(2)} ${DAY_WIDTH} ${rowHeight.toFixed(2)} re f 0.55 G ${PAGE_MARGIN} ${rowBottom.toFixed(2)} ${PAGE_WIDTH-PAGE_MARGIN*2} ${rowHeight.toFixed(2)} re S`);
      text(["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][day.index], PAGE_MARGIN + 8, rowTop - 17, 9, true);
      if (rowHeight >= 34) text(day.date.slice(8), PAGE_MARGIN + 8, rowTop - 30, 7);
      for (const lesson of day.blocks) {
        const x = Math.max(timelineLeft, lesson.left);
        const blockWidth = Math.max(0, Math.min(lesson.width, timelineLeft + timelineWidth - x));
        const y = rowTop - ROW_PADDING - (lesson.lane + 1) * LANE_HEIGHT;
        const height = Math.max(0, Math.min(LANE_HEIGHT - 3, rowTop - ROW_PADDING - Math.max(rowBottom + ROW_PADDING, y)));
        if (blockWidth < 1 || height < 1) continue;
        const fill = lesson.status === "CANCELLED" ? "0.92 0.92 0.92" : PDF_CLASS_TONES[timetableClassColorIndex(lesson.classId, PDF_CLASS_TONES.length)];
        const badge = [lesson.status === "CANCELLED" ? "CANCELLED" : lesson.type, lesson.isSubstitute ? "SUBSTITUTE" : ""].filter(Boolean).join(" / ");
        commands.push(`${fill} rg ${x.toFixed(2)} ${y.toFixed(2)} ${blockWidth.toFixed(2)} ${height.toFixed(2)} re f 0.4 G ${x.toFixed(2)} ${y.toFixed(2)} ${blockWidth.toFixed(2)} ${height.toFixed(2)} re S q ${x.toFixed(2)} ${y.toFixed(2)} ${blockWidth.toFixed(2)} ${height.toFixed(2)} re W n 0 g`);
        const chars = Math.max(1, Math.floor((blockWidth - 8) / 4.8));
        text(lesson.className.slice(0, chars), x + 4, y + height - 10, 8, true);
        if (blockWidth >= 34) text(lesson.subject.slice(0, chars), x + 4, y + height - 20, 7, true);
        if (blockWidth >= 52) text(`${formatClock(lesson.startTime)}-${formatClock(lesson.endTime)}`.slice(0, chars), x + 4, y + height - 30, 6.5);
        if (blockWidth >= 90 && height >= 40) text(String(lesson.platform ?? "Other").slice(0, Math.floor(chars / 2)), x + 4, y + 5, 5.5);
        if (badge && blockWidth >= 180 && height >= 40) text(badge.slice(0, Math.floor(chars / 2)), x + blockWidth / 2, y + 5, 5, true);
        commands.push("Q");
      }
      rowTop = rowBottom;
    }
    return commands.join("\n");
  });
  const cidFont = "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>";
  const objects: string[] = ["", "<< /Type /Catalog /Pages 2 0 R >>", "", cidFont, cidFont, "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> >>"];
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
