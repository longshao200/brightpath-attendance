import { getDb, requireUser } from "@/lib/server-auth";
import { QR_DURATIONS } from "@/lib/lesson-qr";
export async function GET(request:Request){
  try{const user=await requireUser(request);if(!user.teacherId)return Response.json({error:'Sign in as a Teacher to configure QR expiry.'},{status:403});
    const row=await getDb().prepare("SELECT qr_expiry_minutes FROM teachers WHERE id=? AND status='ACTIVE'").bind(user.teacherId).first();
    if(!row)return Response.json({error:'Teacher unavailable.'},{status:403});
    return Response.json({minutes:row.qr_expiry_minutes},{headers:{'cache-control':'no-store'}});
  }catch(error){return error instanceof Response?error:Response.json({error:'Unable to load QR expiry.'},{status:500});}
}
export async function POST(request:Request){
  try{const user=await requireUser(request);if(!user.teacherId)return Response.json({error:'Sign in as a Teacher to configure QR expiry.'},{status:403});
    const body=await request.json();if(!QR_DURATIONS.includes(body.minutes))return Response.json({error:'Choose No Limit or 5, 10, 15, 20 or 30 minutes.'},{status:400});
    const result=await getDb().prepare("UPDATE teachers SET qr_expiry_minutes=? WHERE id=? AND status='ACTIVE'").bind(body.minutes,user.teacherId).run();
    if(!result.meta.changes)return Response.json({error:'Teacher unavailable.'},{status:403});
    return Response.json({minutes:body.minutes});
  }catch(error){
    // The application can be ahead of the reviewed No Limit database migration.
    // Do not acknowledge a save or substitute a timed value when zero is rejected.
    if(error && typeof error==='object' && 'code' in error && error.code==='23514' && 'constraint' in error && error.constraint==='teachers_qr_expiry_minutes_check')
      return Response.json({error:'QR expiry settings are temporarily unavailable. The No Limit database update must be completed before saving.',code:'QR_SETTINGS_SCHEMA_NOT_READY'},{status:503});
    return error instanceof Response?error:Response.json({error:'Unable to save QR expiry.'},{status:500});
  }
}
