import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import {qrWindow} from './support/qr-window-runtime.mjs';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as geometry from '../lib/timetable-geometry.mjs';

const require = createRequire(import.meta.url);
function compile(path, dependencies) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', output)(name => dependencies[name] ?? require(name), exports);
  return exports;
}
const model = compile('../lib/timetable.ts', { './timetable-geometry.mjs': geometry });
// Only toolbar primitives are stubbed; occurrence projection and the full timetable render are real.
const control = ({ children }) => createElement(Fragment, null, children);
const { TeacherTimetable } = compile('../components/teacher-timetable.tsx', {
  '@/lib/timetable': model,
  '@/components/export-file-button': {ExportFileButton:control},
  '@/lib/timetable-geometry.mjs': geometry,
  '@/components/ui/button': { Button: control },
  '@/components/ui/popover': { Popover: control, PopoverContent: control, PopoverTrigger: control },
  '@/components/ui/select': { Select: control, SelectContent: control, SelectItem: control, SelectTrigger: control, SelectValue: control },
});
const classes = [{ id: 'math', name: 'Regular Mathematics', subject: 'Mathematics', teacher_id:'original', teaching_team_ids:['original','team'],teacher_name: 'Original Teacher', platform_type: 'ZOOM' }];
const occurrence = Object.freeze({
  occurrence_key: 'REGULAR:math:slot-sunday:2026-10-11', class_id: 'math', class_slot_id: 'slot-sunday',
  teacher_id: 'original', teacher_name: 'Original Teacher', substitute_teacher_id: 'substitute', substitute_teacher_name: 'Actual Substitute',
  lesson_date: '2026-10-11', start_time: '10:00', end_time: '11:00', type: 'REGULAR', occurrence_status: 'ACTIVE',
});
function render(role, teacherId, rows = [occurrence]) {
  const html = renderToStaticMarkup(createElement(TeacherTimetable, {
    role, effectiveTeacherId: teacherId, setTeacherId() {}, teachers: [], classes, upcoming: rows,
    attendanceLessons: [], weekStart: '2026-10-05', setWeekStart() {},
  }));
  return [...html.matchAll(/<article\b[^>]*data-timetable-lesson[^>]*>[\s\S]*?<\/article>/g)].map(match => match[0]);
}
for (const [role,teacher] of [['TEACHER','original'],['TEACHER','team'],['MAIN_ADMIN',null]]) test(`shared timetable ${role}/${teacher}: legacy assignment never replaces responsibility or identity`,()=>{
 const cards=render(role,teacher);assert.equal(cards.length,1);assert.match(cards[0],/>Original Teacher<\/span>/);assert.match(cards[0],/>REGULAR<\/span>/);assert.match(cards[0],/>ZOOM<\/span>/);assert.doesNotMatch(cards[0],/SUBSTITUTE|COVERED|Actual Substitute|bg-purple-100/);
 const [lesson]=model.buildTimetableDataset([occurrence],classes,teacher,'2026-10-05','2026-10-11');assert.equal(lesson.key,occurrence.occurrence_key);assert.equal(lesson.teacherId,'original');assert.equal(lesson.type,'REGULAR');assert.equal(occurrence.substitute_teacher_id,'substitute');
});
test('legacy Substitute alone and unrelated teacher do not gain Class visibility',()=>{assert.equal(render('TEACHER','substitute').length,0);assert.equal(render('TEACHER','unrelated').length,0);});
test('ordinary Regular lessons and all-teachers deduplication retain original display',()=>{
 const ordinary={...occurrence,occurrence_key:'ordinary',lesson_date:'2026-10-10',substitute_teacher_id:null,substitute_teacher_name:null};const cards=render('MAIN_ADMIN',null,[occurrence,ordinary]);assert.equal(cards.length,2);for(const card of cards){assert.match(card,/>Original Teacher<\/span>/);assert.doesNotMatch(card,/SUBSTITUTE|COVERED/);}
});

const { TeacherWeeklyBoard }=compile('../components/teacher-weekly-board.tsx',{
 '@/lib/lesson-qr-window':{qrWindow},
 '@/lib/timetable':model,
 '@/components/ui/button':{Button:control},
 '@/components/ui/dialog':{Dialog:control,DialogContent:control,DialogDescription:control,DialogHeader:control,DialogTitle:control},
});
for(const teacherId of ['original','team',null,'unrelated'])test(`actual Dashboard weekly board shares all Class lesson types only with authorized team: ${teacherId}`,()=>{
 const rows=['REGULAR','EXTRA','REPLACEMENT'].map((type,index)=>({...occurrence,type,occurrence_key:`shared:${type}`,lesson_date:`2026-10-${9+index}`,substitute_teacher_id:'substitute'}));
 const html=renderToStaticMarkup(createElement(TeacherWeeklyBoard,{teacherId,teachers:[],classes,upcoming:rows,attendanceLessons:[],weekStart:'2026-10-05',setWeekStart(){},openClass(){},async openLesson(){return true;}}));
 const count=[...html.matchAll(/data-primary-status=/g)].length;assert.ok(teacherId==='unrelated'||teacherId==null ? count===0 : count>=3);assert.doesNotMatch(html,/SUBSTITUTE|COVERED|Take Lesson|Actual Substitute/);
 if(teacherId && teacherId!=='unrelated'){assert.match(html,/>EXTRA<\/span>/);assert.match(html,/>REPLACEMENT<\/span>/);}
});
