// Historical fixture setup only. Current cancellation must use the application
// Soft Cancel route; recovery tests explicitly seed the former deleted resource.
export async function seedLegacyDeletedRegular(db, services, lessonId) {
 const lesson=await db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind(lessonId).first();
 if(!lesson||lesson.type!=='REGULAR')throw new Error('Historical setup requires an exact Regular');
 const date=lesson.lesson_date instanceof Date?lesson.lesson_date.toISOString().slice(0,10):String(lesson.lesson_date).slice(0,10);
 const owned=await services.cancelRestoredZoomProvider(lessonId);
 if(owned.status==='SKIPPED'){
  const removed=await services.removeZoomClassOccurrence(String(lesson.class_id),date,String(lesson.start_time),lesson.class_slot_id?String(lesson.class_slot_id):undefined);
  if(removed.status==='FAILED')throw new Error('Historical provider deletion could not be confirmed');
 }
 await db.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").bind(lessonId).run();
 return{status:200,body:{ok:true,cancelledOccurrence:{...lesson,status:'CANCELLED'}}};
}
// Historical fixture setup only. Restore no longer creates a meeting of its own for a
// cancelled Regular; lessons restored before that still own one.
export async function seedLegacyRestoredOneOff(db, services, lessonId, actorId) {
 const lesson=await db.prepare('SELECT * FROM lesson_instances WHERE id=?').bind(lessonId).first();
 const date=lesson.lesson_date instanceof Date?lesson.lesson_date.toISOString().slice(0,10):String(lesson.lesson_date).slice(0,10);
 const restored=await services.restoreZoomClassOccurrence(String(lesson.class_id),date,String(lesson.start_time),lesson.class_slot_id?String(lesson.class_slot_id):undefined,String(lesson.end_time),lessonId,actorId);
 if(restored.status!=='MATCHED')throw new Error(`Historical one-off could not be created: ${restored.error}`);
 await db.prepare("UPDATE lesson_instances SET status='ACTIVE',reason=NULL WHERE id=?").bind(lessonId).run();
 return restored;
}
