import ts from 'typescript';
import {readFileSync} from 'node:fs';
function load(path,deps,result){
 const source=readFileSync(new URL(`../../${path}`,import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 return new Function(...Object.keys(deps),js+'\n'+result)(...Object.values(deps));
}
const time=load('lib/lesson-time.ts',{},'return {malaysiaLessonWindow};');
export const {qrWindow}=load('lib/lesson-qr-window.ts',time,'return {qrWindow};');
