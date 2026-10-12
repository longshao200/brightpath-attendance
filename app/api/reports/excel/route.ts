import {getDb,requireUser} from '@/lib/server-auth';
import {classRosterReport} from '@/lib/class-roster-report';
import {classRosterXlsx} from '@/lib/class-roster-xlsx';
import {reportMonthWindow} from '@/lib/report-month.mjs';
import {reportSlug} from '@/lib/report-pdf-renderer.mjs';
export async function GET(request:Request) {
  try {
    const user=await requireUser(request),p=new URL(request.url).searchParams;
    if(p.get('type')!=='class_students')return Response.json({error:'Excel is available for Class Student List only.'},{status:400});
    const month=p.get('month')??'',window=reportMonthWindow(month);
    if(!window)return Response.json({error:'Invalid report month.'},{status:400});
    const id=p.get('id')??'all',classes=await classRosterReport(getDb(),user,id);
    const subject=id==='all'?(user.role==='TEACHER'?'All My Classes':'All Classes'):classes[0].name;
    const bytes=await classRosterXlsx(classes,window.label);
    return new Response(bytes,{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="brightpath-class-student-list-${reportSlug(subject)}-${month}.xlsx"`,'Cache-Control':'private, no-store'}});
  }catch(error){if(error instanceof Response)return error;return Response.json({error:'Unable to generate this Excel report.'},{status:500});}
}
