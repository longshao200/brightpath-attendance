import {getDb,requireUser} from '@/lib/server-auth';
import {reportConfig} from '@/lib/reports-v2-model';
import {reportOptions,reportSnapshot} from '@/lib/reports-v2';
export async function GET(request:Request){
 try{const user=await requireUser(request),db=getDb(),p=new URL(request.url).searchParams;
 const result=p.get('options')==='1'?await reportOptions(db,user):await reportSnapshot(db,user,reportConfig(p));
 return Response.json(result,{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){if(error instanceof Response)return error;console.error('Report read failed',error);return Response.json({error:'Unable to load report. Please retry.'},{status:500});}
}
