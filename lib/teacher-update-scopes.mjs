const studentChanges = new Set(['add_student','edit_student','archive_student','bulk_students','bulk_permanent_remove_students','permanent_delete_student']);
const attendance = new Set(['set_attendance','save_lesson_note','save_lesson_recording_link','choose_lesson_recording']);
const app = new Set(['add_class','edit_class','sync_saved_class_zoom','ensure_regular_occurrence','schedule_lesson','edit_scheduled_lesson','reschedule_replacement','cancel_lesson','restore_lesson','enrol_student','remove_enrolment','start_session','edit_session','edit_closed_attendance','remove_attendance','restore_attendance','remove_class','restore_class','permanent_delete_class','void_empty_class_sessions']);
export const sharedStudentChanges = action => studentChanges.has(String(action));
export function updateScopes(path, action) {
 const name=String(action);
 if(path==='/api/zoom-schedule')return ['submit','approve','reject','cancel'].includes(name)?['app','zoom']:[];
 if(path!=='/api/app')return [];
 if(attendance.has(name))return ['attendance'];
 if(name==='edit_teacher')return ['app','zoom'];
 if(['deactivate_qr','activate_qr','reset_qr'].includes(name))return ['app','attendance'];
 if(name==='close_session')return ['attendance','zoom'];
 if(studentChanges.has(name))return ['app','attendance'];
 return app.has(name)?['app','attendance','zoom']:[];
}
