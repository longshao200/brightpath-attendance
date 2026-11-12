import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture } from './support/attendance-integrity-runtime.mjs';
import { compile } from './support/route-runtime.mjs';

const page=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const source=page.slice(page.indexOf('function activeRosterForClass('),page.indexOf('function getMalaysiaDefaults('));
const roster=compile(source,{},'return activeRosterForClass;');
test('authoritative Level is projected through the actual roster SQL for Class Detail and Enrolment',async(t)=>{
  const h=fixture(t);const rows=(await h.deps.loadActiveClassRoster(h.db,h.teacher('alice'),'qa-class')).results;
  const student=h.sqlite.prepare("SELECT * FROM students WHERE id='qa-student'").get();
  assert.equal(student.level,'F4');assert.equal(rows.find(r=>r.student_id===student.id).level,student.level);
  assert.equal(roster({classStudents:rows,students:[student]},'qa-class').find(r=>r.student_id===student.id).level,'F4');
});
test('Class Detail uses the current Student Level after a targeted edit or an older incomplete roster projection',()=>{
  const data={students:[{id:'qa-student',level:'F4'}],classStudents:[{class_id:'qa-class',student_id:'qa-student'}]};
  assert.equal(roster(data,'qa-class')[0].level,'F4');data.students[0].level='F5';assert.equal(roster(data,'qa-class')[0].level,'F5');
  data.students[0].level=null;data.classStudents[0].level='F4';assert.equal(roster(data,'qa-class')[0].level,null,'Cleared Level must not resurrect an older roster value');
  assert.equal(roster({...data,students:[]},'qa-class')[0].level,'F4','Scoped roster stays authoritative when no Student profile is available');
});
