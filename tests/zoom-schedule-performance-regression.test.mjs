import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';
import {constructZoomClassPrefill} from '../lib/zoom-import-prefill.mjs';

for(const postgres of [false,true])for(const actor of ['qa-admin','ngck'])test(`bounded source reads keep eligibility and permission (${actor}, ${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres);
 for(let n=1;n<=72;n++)await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,'qa-fixed','qa-fixed-slot','qa-junwei','REGULAR',?,?,'09:00','10:00')",['perf-source-'+n,n===1?'CANCELLED':'ACTIVE',h.deps.addDays(h.date,1+(n%45))]);
 const prepare=h.db.prepare.bind(h.db),reads=[];
 h.db.prepare=sql=>{if(sql.includes('source_m.provider_account_key AS original_provider_account_key'))reads.push(sql);return prepare(sql);};
 const result=await h.call(actor,'zoom-schedule');assert.equal(result.status,200,JSON.stringify(result.body));
 assert.equal(reads.length,2,'more than 64 candidates need exactly two bounded eligibility reads');
 const sources=result.body.replacementSourceLessons;
 assert.equal(sources.filter(row=>row.id.startsWith('perf-source-')).length,71);
 assert.ok(!sources.some(row=>row.id==='perf-source-1'));
 const zoomSources=sources.filter(row=>row.original_platform_type==='ZOOM'),otherSources=sources.filter(row=>row.original_platform_type!=='ZOOM');
 assert.ok(zoomSources.every(row=>row.original_provider_account_key&&row.original_zoom_meeting_id));
 // Non-Zoom Regular sources (new meeting, no provider source) never carry a Zoom identity.
 assert.ok(otherSources.length>0&&otherSources.every(row=>!row.original_provider_account_key&&!row.original_zoom_meeting_id&&row.class_id==='qa-team'));
 assert.equal(h.calls.length,0,'board must not verify individual meetings');
 const denied=await h.call('qa-outsider','zoom-schedule');assert.equal(denied.status,200);assert.deepEqual(denied.body.replacementSourceLessons,[]);
 await h.exec("UPDATE zoom_class_mappings SET disposition='IGNORED',class_id=NULL,class_slot_id=NULL");
 const missing=await h.call(actor,'zoom-schedule');assert.equal(missing.status,200);assert.deepEqual(missing.body.replacementSourceLessons.filter(row=>row.class_id==='qa-fixed'),[],'unmapped Zoom sources are never offered');
});

for(const postgres of [false,true])for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4'])test(`Extra approve for actual imported class keeps provider verification and calendar gates (${account}, ${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await zoomRepairFixture(t,postgres);
 const day=h.date,meetingId='9191';
 h.meetings.set(`${account}:${meetingId}`,{id:9191,host_id:'qa-host',topic:'Imported Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${day}T18:00:00+08:00`,duration:60,join_url:'https://zoom.us/j/9191',recurrence:{type:2,repeat_interval:1,weekly_days:String(new Date(day+'T00:00:00Z').getUTCDay()+1),end_times:50},occurrences:[]});
 const draft=constructZoomClassPrefill({providerAccountKey:account,meetingId,hostId:'qa-host',topic:'Imported Math',weeklySchedules:[{startDate:day,startTime:'18:00',endTime:'19:00'}]},()=>crypto.randomUUID());
 draft.teacherIds=['qa-ngck'];draft.weeklySlots.forEach(s=>s.teacherIds=['qa-ngck']);
 const imported=await h.call('ngck','app',{action:'add_class',...draft,subject:'Math',startDate:day,calendarSyncEnabled:false});
 assert.equal(imported.status,201,JSON.stringify(imported.body));
 // Since QA 2026-12-24 Import schedules the meeting from its rows. This case is
 // about approval while Zoom shows no occurrence at all, so Zoom holds none again.
 h.meetings.get(`${account}:${meetingId}`).occurrences=[];
 const identity=await h.identity(),bookingId=crypto.randomUUID();
 const slot=(await h.exec("SELECT id FROM class_weekly_slots WHERE class_id=?",[imported.body.id])).results[0].id;
 const submitted=await h.call('ngck','zoom-schedule',{action:'submit',bookingId,classId:imported.body.id,teacherId:'qa-ngck',classSlotId:slot,type:'EXTRA',lessonDate:day,startTime:'20:00',endTime:'21:00',providerAccountKey:account,calendarSyncEnabled:false});assert.equal(submitted.status,201,JSON.stringify(submitted.body));
 h.calls.length=0;
 assert.equal((await h.call('ngck','zoom-schedule',{action:'approve',bookingId,providerAccountKey:account})).status,403);assert.equal(h.calls.length,0);
 const sql=[],prepare=h.db.prepare.bind(h.db);h.db.prepare=query=>{sql.push(query);return prepare(query);};
 const response=await h.schedule.POST(new Request('https://qa.local/api/zoom-schedule',{method:'POST',headers:{cookie:h.cookies['qa-admin'],'content-type':'application/json'},body:JSON.stringify({action:'approve',bookingId,providerAccountKey:account})}));
 const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));
 assert.match(response.headers.get('Server-Timing'),/auth;dur=.*total;dur=/);
 assert.equal(sql.filter(s=>s.includes('SELECT l.* FROM lesson_calendar_links')||s.includes('SELECT ct.class_id,ct.teacher_id,t.english_name AS teacher_name')).length,0,'approval does not load calendar display metadata');
 assert.ok(sql.some(s=>s.includes('LIMIT 0')&&s.includes('lesson_instances')),'calendar schema gate stays before provider work');
 // The Extra gets the Class link at once: no lent or completed Regular is needed. Same meeting, nothing created or deleted.
 assert.equal(body.awaitingOccurrence,false);assert.equal(body.providerMeetingId,meetingId);
 // Zoom lost every lesson of this full series, so the notice stays until it shows them again.
 assert.match(body.zoomWarning,/Zoom is not updated yet/);
 assert.ok(h.calls.every(c=>['GET','PATCH'].includes(c.method)&&(c.method==='GET'||c.path===`/v2/meetings/${meetingId}`)));
 assert.deepEqual(await h.identity(),identity,'Extra must preserve the imported recurring identity');
 h.calls.length=0;
 const retry=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId,providerAccountKey:account});
 assert.equal(retry.status,200);assert.ok(h.calls.every(c=>c.method==='GET'));
 const projected=await h.call('ngck','zoom-schedule');assert.equal(projected.status,200);
 const shown=projected.body.items.filter(row=>row.booking_id===bookingId);
 // The approved Extra is already a lesson on the board: exactly one row and no duplicate booking card, with the Class meeting.
 assert.equal(shown.length,1);assert.equal(shown[0].type,'EXTRA');assert.ok(shown[0].occurrence_id);assert.equal(shown[0].booking_status,'BOOKED');assert.equal(shown[0].provider_account_key,account);assert.equal(String(shown[0].provider_meeting_id??shown[0].zoom_meeting_id),meetingId);
});
