import { upcomingQrLessons, resolveDownloadQrLessons } from '@/lib/qr-upcoming-lessons';
import { startDownloadQr } from '@/lib/qr-manual-start';
import { getDb, requireUser } from "@/lib/server-auth";
import { env } from "cloudflare:workers";
import { portalBaseUrl } from "@/lib/portal-urls";
import { prepareLessonQrIssuance, qrLessonEligible, qrLessonSql, qrWindow } from "@/lib/lesson-qr";

async function classAccess(user: Awaited<ReturnType<typeof requireUser>>, classId: string) {
  const row=await getDb().prepare(`SELECT c.id,c.name FROM classes c WHERE c.id=? AND c.status='ACTIVE' AND
    (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
      OR EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND li.status='ACTIVE' AND li.substitute_teacher_id=?))`)
    .bind(classId,user.role,user.teacherId,user.teacherId,user.teacherId).first<Record<string,unknown>>();
  if(!row)throw new Response(JSON.stringify({error:"Class not found or access denied."}),{status:403,headers:{"content-type":"application/json"}});
  return row;
}
export async function GET(request:Request){
  try{
    const user=await requireUser(request);const classId=new URL(request.url).searchParams.get('classId')??'';
    const classRow=await classAccess(user,classId);
    const rows=await upcomingQrLessons(user,classId);
    return Response.json({class:classRow,occurrences:rows.map(row=>({id:row.id,lesson_date:row.lesson_date,start_time:row.start_time,end_time:row.end_time,type:row.type,teacher_name:row.teacher_name,sessionId:row.session_id,status:row.session_status??'UPCOMING',canStart:true,hasPreviousRound:Number(row.qr_revision??0)>0}))},{headers:{'cache-control':'no-store'}});
  }catch(error){return error instanceof Response?error:Response.json({error:'Unable to load lesson QR downloads.'},{status:500});}
}
export async function POST(request:Request){
  try{
    const user=await requireUser(request);const body=await request.json();
    if(typeof body.classId!=='string'||!Array.isArray(body.occurrenceIds)||body.occurrenceIds.length<1||body.occurrenceIds.length>200||body.occurrenceIds.some((id:unknown)=>typeof id!=='string'||id.length>200))return Response.json({error:'Select between 1 and 200 lessons per download.'},{status:400});
    await classAccess(user,body.classId);
    const ids=[...new Set<string>(body.occurrenceIds)];
    if(body.action==='start'&&ids.length!==1)return Response.json({error:'Select one exact lesson to start.'},{status:400});
    await resolveDownloadQrLessons(user,body.classId,ids);
    if(body.action==='start'){
      const row=await getDb().prepare('SELECT class_id FROM lesson_instances WHERE id=?').bind(ids[0]).first<Record<string,unknown>>();
      if(row?.class_id!==body.classId)return Response.json({error:'Lesson unavailable.'},{status:409});
      return Response.json(await startDownloadQr(user,ids[0]),{headers:{'cache-control':'no-store'}});
    }
    const load=async()=>getDb().prepare(`${qrLessonSql} WHERE li.id IN (${ids.map(()=>'?').join(',')}) AND li.class_id=?
      AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?) OR li.substitute_teacher_id=?)`)
      .bind(...ids,body.classId,user.role,user.teacherId,user.teacherId,user.teacherId).all<Record<string,unknown>>();
    const reject=(rows:Record<string,unknown>[],issued=false)=>ids.flatMap((id,index)=>{
      const row=rows.find(row=>row.id===id);
      return !row||!qrLessonEligible(row)||!qrWindow(row).downloadable||(issued&&(row.revoked||row.qr_active_lesson_id!==row.id||row.credential_revision!==row.qr_revision||!row.access_code))
        ?[{id,label:`Selected lesson ${index+1}`,error:'Unavailable or access changed. Refresh the lesson list.'}]:[];
    });
    const before=await load();let rejected=reject(before.results);
    if(rejected.length)return Response.json({error:'Some selected lessons could not be exported. No images were downloaded.',rejected},{status:409});
    // One transactional issuance batch bounds database round trips on mobile
    // and for larger classes. Issuance never writes Attendance state.
    await getDb().batch(await Promise.all(before.results.map(row=>prepareLessonQrIssuance(user,row))));
    const after=await load();rejected=reject(after.results,true);
    if(rejected.length)return Response.json({error:'Some selected lessons could not be exported. No images were downloaded.',rejected},{status:409});
    const exports=ids.map(id=>{const row=after.results.find(row=>row.id===id)!;return {id:row.id,className:row.class_name,lessonDate:row.lesson_date,startTime:row.start_time,endTime:row.end_time,type:row.type,validityMinutes:Number(row.duration_minutes??row.configured_minutes),url:`${portalBaseUrl('PUBLIC_QR',env as unknown as Record<string,unknown>,new URL(request.url).origin).origin}/qr?token=${encodeURIComponent(String(row.access_code))}`};});
    return Response.json({exports},{headers:{'cache-control':'no-store'}});
  }catch(error){return error instanceof Response?error:Response.json({error:'Unable to prepare QR downloads.'},{status:500});}
}
