import test from 'node:test';
import assert from 'node:assert/strict';
import {monthlyAttendance,monthlyPdfSections} from '../lib/monthly-attendance.mjs';
import {makeReportPdf} from '../lib/report-pdf-renderer.mjs';
import {readFileSync} from 'node:fs';
import {component,primitives,elements,text} from './support/component-runtime.mjs';

const rows=[['c','10:00','PRESENT'],['a','09:00','ABSENT'],['b','10:00','PRESENT']].map(([session_id,start_time,status])=>({session_id,occurrence_id:session_id,lesson_date:'2024-02-01',start_time,end_time:'11:00',session_status:'CLOSED',lesson_status:'COMPLETED',class_id:'class',class_name:'课程 Class',student_id:'student',student_name:'陈同名 Alex',status}));
test('numbered marks and PDF Lesson times share stable chronological identities, including tied times and shuffled input',()=>{
 const first=monthlyAttendance(rows,'class','2024-02','2024-02-29')[0];
 const second=monthlyAttendance([...rows].reverse(),'class','2024-02','2024-02-29')[0];
 assert.deepEqual(first,second);
 assert.deepEqual(first.rows[0].cells[0].marks,[{number:1,status:'A'},{number:2,status:'P'},{number:3,status:'P'}]);
 assert.deepEqual(first.lessonTimes.map(r=>[r.number,r.time]),[[1,'09:00–11:00'],[2,'10:00–11:00 · Lesson 1'],[3,'10:00–11:00 · Lesson 2']]);
 const sections=monthlyPdfSections([first],'class');
 assert.equal(sections[0].rows[0][1],'#1 A\n#2 P\n#3 P');
 assert.deepEqual(sections[1].rows.map(r=>r[0]),['2024-02-01 · #1','2024-02-01 · #2','2024-02-01 · #3']);
 assert.ok(Math.abs(sections[0].widths.reduce((a,b)=>a+b,0)-1107)<0.001);
 assert.match(Buffer.from(makeReportPdf('Monthly',[],sections,{landscape:true,format:'a3'})).toString(),/MediaBox \[0 0 1191 842\]/);
 assert.doesNotMatch(JSON.stringify(sections),/"[abc]"|occurrence_id/);
});
test('a later enrolment keeps earlier numbered cell blank; CLOSED history remains separate from current roster',()=>{
 const historic=[...rows,{...rows[0],student_id:'different',student_name:'陈同名 Alex'}];
 const group=monthlyAttendance(historic,'class','2024-02','2024-02-29')[0];
 assert.equal(group.rows.length,2);
 const later=group.rows.find(r=>r.id==='different');assert.deepEqual(later.cells[0].marks,[{number:3,status:'P'}]);
 assert.deepEqual(later.cells[1].marks,[]);
 assert.equal(monthlyAttendance([...historic,...rows.map(r=>({...r,session_id:`open-${r.session_id}`,session_status:'OPEN'}))],'class','2024-02','2024-02-29')[0].lessonTimes.length,3);
});
test('actual monthly component has keyboard/touch lesson popovers, distinct labels and an internally scrolling sticky first column',()=>{
 const source=readFileSync(new URL('../components/monthly-attendance-table.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
 const render=component(source,primitives(source),'MonthlyAttendanceTable');
 const group=monthlyAttendance(rows,'class','2024-02','2024-02-29')[0];
 const tree=render({group,kind:'class'});
 const control=elements(tree).find(n=>n.type==='Button');assert.match(control.props['aria-label'],/陈同名 Alex.*lesson times/);
 assert.match(text(control),/#A#P#P/);assert.deepEqual(elements(control).filter(n=>n.type==='span'&&typeof n.props.children==='number').map(n=>n.props.children),[]);assert.equal(control.props.children[2].props.children[0].props.children[1],3);
 assert.equal(elements(tree).filter(n=>n.type==='Popover').length,1);
 assert.match(elements(tree).find(n=>n.type==='th'&&n.props.scope==='row').props.className,/sticky left-0.*whitespace-normal/);
 assert.match(source,/overflow-x-auto/);assert.match(control.props.className,/min-h-11/);
});
test('actual exported CID PDF is readable by the browser PDF.js parser with Chinese and a single Current roster note',async()=>{
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const bytes=makeReportPdf('Class Student List · Feb 2024',['Current roster'],[
  {heading:'课程 Class',headers:['Student'],widths:[511],rows:[['陈同名 Alex']]},
  {heading:'空班 Empty Class',newPage:true,headers:['Student'],widths:[511],rows:[['No enrolled students']]},
 ]);
 const task=getDocument({data:bytes,cMapUrl:new URL('../public/pdf-cmaps/',import.meta.url).pathname,cMapPacked:true,useSystemFonts:true});
 try{
  const pdf=await task.promise;assert.equal(pdf.numPages,2);
  const contents=[];
  for(let i=1;i<=pdf.numPages;i++)contents.push((await(await pdf.getPage(i)).getTextContent()).items.map(item=>item.str??'').join(' ').replace(/\s+/g,' '));
  assert.match(contents[0],/课程 Class/);assert.match(contents[0],/陈同名 Alex/);assert.match(contents[1],/空班 Empty Class/);
  assert.equal(contents.join(' ').match(/Current roster/g).length,1);
 }finally{await task.destroy();}
});
