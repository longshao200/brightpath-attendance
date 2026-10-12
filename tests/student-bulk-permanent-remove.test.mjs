import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
const page=await readFile(new URL('../app/page.tsx',import.meta.url),'utf8');
test('bulk Student toolbar retains Enrol, Remove from Class, Archive and a separate permanent action',()=>{
 const toolbar=page.slice(page.indexOf('role="toolbar" aria-label="Selected Student actions"'),page.indexOf('{filteredStudents.length ?'));
 for(const label of ['Enrol to Class','Remove from Class','Archive','Permanently Remove'])assert.ok(toolbar.includes(label));
 assert.match(toolbar,/variant="destructive"/);
});
