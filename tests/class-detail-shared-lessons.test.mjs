import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const classRow={id:'class'};
const lesson={occurrence_key:'key',lesson_date:'2026-10-08'};

const page = await readFile(new URL('../components/workspace/brightpath-workspace.tsx', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
function compile(source, dependencies, exported) {
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return new Function('require', ...Object.keys(dependencies), `const exports = {};\n${output}\nreturn ${exported};`)(require, ...Object.values(dependencies));
}
test('Class Detail start sends exact occurrence, opens Attendance and reports lifecycle errors', async () => {
  const source = page.slice(page.indexOf('  async function start(row:'), page.indexOf('  async function restoreLesson('));
  const requests=[], opened=[], errors=[], busy=[];
  const deps = { classRow, classAttendanceLock: {current:false}, setBusy: value => busy.push(value), setError: value => errors.push(value), close: () => {}, history: [], viewHistory: () => {}, openLive: session => opened.push(session),
    post: async payload => { requests.push(payload); return { session: { id:'session', status:'OPEN' } }; } };
  const start = compile(source,deps,'start');
  await start({ ...lesson, occurrence_id:'exact' });
  assert.equal(requests[0].action,'start_session'); assert.equal(requests[0].occurrenceId,'exact'); assert.equal(opened.length,1); assert.deepEqual(busy,['key','']);
  const failure=compile(source,{ ...deps, post:async()=>{throw new Error('Lesson changed. Refresh before retrying.');} },'start');await failure({ ...lesson, occurrence_id:'exact' });assert.equal(errors.at(-1),'Lesson changed. Refresh before retrying.');
});
