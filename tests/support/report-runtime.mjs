import {classRosterStudents} from "../../lib/class-roster-order.mjs";
import {readFileSync} from 'node:fs';
import {compile} from './route-runtime.mjs';
import {attendanceStatus} from '../../lib/attendance-status.mjs';
import {attendanceReportType,attendanceReportLabel,effectiveAttendanceLesson,effectiveAttendance,monthlyAttendance,monthlyPdfSections,attendanceDateGrid,reportNameMatches,reportRangeLabel} from '../../lib/monthly-attendance.mjs';
export const classRosterReport=compile(readFileSync(new URL('../../lib/class-roster-report.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,''),{classRosterStudents},'return classRosterReport;');
export const reportDeps={attendanceReportType,attendanceReportLabel,effectiveAttendanceLesson,classRosterStudents,attendanceStatus,effectiveAttendance,monthlyAttendance,monthlyPdfSections,attendanceDateGrid,reportNameMatches,reportRangeLabel,classRosterReport};
import {reportMonthWindow} from '../../lib/report-month.mjs';
import {makeReportPdf,reportSlug} from '../../lib/report-pdf-renderer.mjs';
import {buildStudentAttendanceSummary,formatAttendanceRate} from '../../lib/attendance-report-summary.ts';
export function pdfRoute(h,actor,renderer=makeReportPdf){const source=readFileSync(new URL('../../app/api/reports/pdf/route.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');return compile(source,{...h.deps,...reportDeps,requireUser:async()=>actor,reportMonthWindow,reportSlug,makeReportPdf:renderer,buildStudentAttendanceSummary,formatAttendanceRate},'return GET;');}
