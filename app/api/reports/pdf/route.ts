import { getDb, requireUser } from "@/lib/server-auth";

type AttendanceRow = {
  session_id: string;
  class_id: string;
  student_id: string;
  lesson_date: string;
  class_name: string;
  teacher_name: string | null;
  student_name: string;
  status: string;
};

function pdfText(value: unknown) {
  return String(value ?? "").normalize("NFKD").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1");
}

function makePdf(title: string, period: string, type: string, rows: AttendanceRow[]) {
  const attended = rows.filter((row) => row.status === "PRESENT" || row.status === "LATE").length;
  const absent = rows.filter((row) => row.status === "ABSENT").length;
  const leave = rows.filter((row) => row.status === "LEAVE").length;
  const sessions = new Set(rows.map((row) => row.session_id)).size;
  const students = new Set(rows.map((row) => row.student_id)).size;
  const rate = rows.length ? Math.round(attended / rows.length * 100) : 0;
  const breakdownField: "student_name" | "class_name" | "teacher_name" = type === "student" ? "student_name" : type === "teacher" ? "teacher_name" : "class_name";
  const breakdown = Array.from(rows.reduce((map, row) => {
    const name = String(row[breakdownField] ?? "Unassigned");
    const current = map.get(name) ?? { name, records: 0, attended: 0, absent: 0, leave: 0 };
    current.records += 1;
    if (row.status === "PRESENT" || row.status === "LATE") current.attended += 1;
    if (row.status === "ABSENT") current.absent += 1;
    if (row.status === "LEAVE") current.leave += 1;
    map.set(name, current);
    return map;
  }, new Map<string, { name: string; records: number; attended: number; absent: number; leave: number }>()).values()).sort((a, b) => a.name.localeCompare(b.name));
  const lines = [
    title,
    `Reporting period: ${period}`,
    `Completed lessons: ${sessions} | Students: ${students} | Attendance rate: ${rate}%`,
    `Present/Late: ${attended} | Absent: ${absent} | Leave: ${leave} | Finalized records: ${rows.length}`,
    "",
    `${type === "student" ? "Student" : type === "teacher" ? "Teacher" : "Class"} | Attendance entries | Present | Absent | Leave | Rate`,
    ...breakdown.map((row) => `${row.name} | ${row.records} | ${row.attended} | ${row.absent} | ${row.leave} | ${row.records ? Math.round(row.attended / row.records * 100) : 0}%`),
    "",
    `Generated: ${new Date().toISOString().slice(0, 10)}`,
  ];
  const pages = Array.from({ length: Math.max(1, Math.ceil(lines.length / 42)) }, (_, page) => lines.slice(page * 42, page * 42 + 42));
  const objects: string[] = [];
  const pageIds = pages.map((_, index) => 4 + index * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((pageLines, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const content = ["BT", "/F1 9 Tf", "44 800 Td", "12 TL", ...pageLines.map((line, lineIndex) => `${lineIndex ? "T* " : ""}(${pdfText(line).slice(0, 115)}) Tj`), "ET"].join("\n");
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let objectId = 1; objectId < objects.length; objectId += 1) {
    offsets[objectId] = pdf.length;
    pdf += `${objectId} 0 obj\n${objects[objectId]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let objectId = 1; objectId < objects.length; objectId += 1) pdf += `${String(offsets[objectId]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const params = new URL(request.url).searchParams;
    const type = params.get("type") ?? "general";
    const selectedId = params.get("id") ?? "all";
    const month = params.get("month") ?? "all";
    const start = params.get("start");
    const end = params.get("end");
    if (!["general", "class", "student", "teacher"].includes(type)) return Response.json({ error: "Invalid report type." }, { status: 400 });
    const conditions = ["s.status='CLOSED'"];
    const values: string[] = [];
    if (user.role === "TEACHER") {
      conditions.push("s.teacher_id=?");
      values.push(String(user.teacherId));
    }
    if (selectedId !== "all") {
      if (type === "class") { conditions.push("s.class_id=?"); values.push(selectedId); }
      else if (type === "student") { conditions.push("ar.student_id=?"); values.push(selectedId); }
      else if (type === "teacher" && user.role === "MAIN_ADMIN") { conditions.push("s.teacher_id=?"); values.push(selectedId); }
      else if (type === "teacher" && selectedId !== String(user.teacherId)) return Response.json({ error: "Access denied." }, { status: 403 });
      else if (type === "general") return Response.json({ error: "Invalid report scope." }, { status: 400 });
    }
    if (start || end) {
      if (!start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return Response.json({ error: "Invalid report period." }, { status: 400 });
      conditions.push("li.lesson_date>=? AND li.lesson_date<=?");
      values.push(start, end);
    } else if (month !== "all") {
      if (!/^\d{4}-\d{2}$/.test(month)) return Response.json({ error: "Invalid report period." }, { status: 400 });
      conditions.push("substr(li.lesson_date, 1, 7)=?");
      values.push(month);
    }
    const result = await getDb().prepare(`SELECT s.id AS session_id, s.class_id, ar.student_id, li.lesson_date,
      c.name AS class_name, t.english_name AS teacher_name, ar.student_name_snapshot AS student_name, ar.status
      FROM attendance_records ar
      JOIN attendance_sessions s ON s.id=ar.attendance_session_id
      JOIN lesson_instances li ON li.id=s.lesson_instance_id
      JOIN classes c ON c.id=s.class_id
      LEFT JOIN teachers t ON t.id=s.teacher_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY li.lesson_date DESC, c.name, ar.student_name_snapshot`).bind(...values).all<AttendanceRow>();
    const first = result.results[0];
    const subject = selectedId === "all" ? "All" : type === "class" ? first?.class_name : type === "student" ? first?.student_name : first?.teacher_name;
    const reportName = type === "general" ? "Centre Attendance Summary" : type === "class" ? "Class Attendance Report" : type === "student" ? "Student Attendance Report" : "Teacher Attendance Report";
    const period = start && end ? `${start} to ${end}` : month === "all" ? "All Periods" : month;
    const title = `BrightPath ${reportName} - ${subject ?? "No records"}`;
    const pdf = makePdf(title, period, type, result.results);
    const filename = `brightpath-${type === "general" ? "centre-summary" : `${type}-attendance-report`}-${(start ?? month).replace(/[^0-9-]/g, "") || "all"}.pdf`;
    return new Response(pdf, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "Unable to generate this PDF report." }, { status: 500 });
  }
}
