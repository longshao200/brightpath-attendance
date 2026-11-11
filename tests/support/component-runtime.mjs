import * as lessonPlatform from '../../lib/lesson-platform.mjs';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
export function component(source,deps,exported) {
 for(const [name,value] of Object.entries(lessonPlatform))if(!(name in deps)&&source.includes(name))deps={...deps,[name]:value};
 const javascript=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 return new Function('require',...Object.keys(deps),`const exports={};\n${javascript}\nreturn ${exported};`)(require,...Object.values(deps));
}
export function hooks(){const values=[],refs=[];let cursor=0,refCursor=0;return{reset(){cursor=0;refCursor=0;},useState(initial){const key=cursor++;if(!(key in values))values[key]=typeof initial==='function'?initial():initial;return[values[key],next=>{values[key]=typeof next==='function'?next(values[key]):next;}];},useRef(value){const index=refCursor++;if(!(index in refs))refs[index]={current:value};return refs[index];},useEffect(){},useMemo:fn=>fn(),useCallback:fn=>fn,values};}
export function elements(tree){if(Array.isArray(tree))return tree.flatMap(elements);return tree?.props?[tree,...elements(tree.props.children)]:[];}
export function text(tree){if(Array.isArray(tree))return tree.map(text).join('');return tree?.props?text(tree.props.children):typeof tree==='string'?tree:'';}
export function primitives(source){const parsed=ts.createSourceFile('component.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const deps={};function visit(node){if((ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))&&ts.isIdentifier(node.tagName)&&/^[A-Z]/.test(node.tagName.text))deps[node.tagName.text]=node.tagName.text;ts.forEachChild(node,visit);}visit(parsed);return deps;}
