import { lessonCalendarState } from '../../lib/lesson-calendar-state.mjs';
import { lessonCalendarSyncRequested } from '../../lib/lesson-calendar-preference.mjs';
export function zoomCalendarFixture(h) {
 h.sqlite.exec(`ALTER TABLE zoom_booking_requests ADD COLUMN calendar_sync_enabled INTEGER NOT NULL DEFAULT 0;
 CREATE TABLE teacher_calendar_connections(teacher_id TEXT,provider TEXT DEFAULT 'GOOGLE',calendar_id TEXT,calendar_sync_default_enabled INTEGER DEFAULT 1);
 INSERT INTO teacher_calendar_connections VALUES('alice','GOOGLE','alice-calendar',1),('bob','GOOGLE','bob-calendar',1);`);
 return {lessonCalendarState,lessonCalendarSyncRequested,syncLessonToGoogle:async()=>({status:'SKIPPED'}),waitUntil:task=>task.catch(()=>{})};
}
