import {readFileSync} from 'node:fs';
import {compile} from './route-runtime.mjs';
import {reportDeps} from './report-runtime.mjs';
import {attendanceMarker} from '../../lib/attendance-status.mjs';
import {buildStudentAttendanceSummary} from '../../lib/attendance-report-summary.ts';
import {reportMonthWindow} from '../../lib/report-month.mjs';
import {makeReportPdf,reportSlug} from '../../lib/report-pdf-renderer.mjs';
const source=path=>readFileSync(new URL(`../../${path}`,import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
export const healthModel=compile(source('lib/attendance-health.ts'),{buildStudentAttendanceSummary},'return {buildAttendanceHealth,healthLevel,rankHealthStudents,matchesHealth};');
const {buildAttendanceHealth}=healthModel;
export const model=compile(source('lib/reports-v2-model.ts'),{attendanceMarker,reportMonthWindow,buildAttendanceHealth},'return {buildReportsV2,reportsV2PdfSections,reportConfig,reportParams,malaysiaReportMonth,scheduledMinutes,teachingRecords,teachingType,teachingStatus,reportDisplayDate,reportDisplayTime};');
export function reportHandlers(h){
 const service=compile(source('lib/reports-v2.ts'),{...reportDeps,...model,reportMonthWindow},'return {reportSnapshot,reportOptions};');
 const deps={...h.deps,...reportDeps,...model,...service,reportMonthWindow,makeReportPdf,reportSlug,requireUser:h.auth.requireUser};
 return {service,data:compile(source('app/api/reports/route.ts'),deps,'return GET;'),pdf:compile(source('app/api/reports/pdf/route.ts'),deps,'return GET;')};
}
