import { env } from 'cloudflare:workers';
import { getDb, requireUser } from '@/lib/server-auth';
import { executeTestManualJob } from '@/lib/test-manual-jobs.mjs';
import { finalizeDueQrAttendance } from '@/lib/attendance-auto-finalize';
import { captureUpdateRecipients, publishCommittedUpdate, type UpdatesEnvironment } from '@/lib/teacher-update-publication';

export async function POST(request: Request) {
  if (env.ENVIRONMENT !== 'test') return Response.json({error:'Not found'},{status:404});
  if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({error:'Cross-origin request denied'},{status:403});
  try {
    const actor = await requireUser(request,'MAIN_ADMIN');
    const body = await request.json() as {name:string;key:string};
    const db = getDb();
    const result = await executeTestManualJob(db,actor,body,async()=>{
      if (body.name === 'attendance-finalize') return finalizeDueQrAttendance(db,Date.now(),async classId=>{
        const action = {action:'close_session',classId};
        const recipients = await captureUpdateRecipients(db,'/api/app',action,true);
        await publishCommittedUpdate(db,env as UpdatesEnvironment,recipients,action,{ok:true},Date.now());
      });
      return { reachable: Boolean(await db.prepare('SELECT 1 AS reachable').first()) };
    });
    return Response.json(result);
  } catch(error) {
    if (error instanceof Response) return error;
    return Response.json({error:'TEST_MANUAL_JOB_REJECTED_OR_UNCONFIRMED'},{status:409});
  }
}
