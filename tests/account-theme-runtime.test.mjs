import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';

function compile(path, dependencies, exports) {
  const source=readFileSync(new URL(path,import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  return new Function(...Object.keys(dependencies),js+';return {'+exports+'};')(...Object.values(dependencies));
}
const helpers=compile('../lib/account-theme.ts',{},'readAccountTheme,saveAccountTheme,preferenceStorageMissing');
function fixture() {
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE accounts(id text PRIMARY KEY); INSERT INTO accounts VALUES (\'admin\'), (\'teacher\');');
 sqlite.exec(readFileSync(new URL('../drizzle/0027_account_preferences.sql',import.meta.url),'utf8'));
 const db={prepare(sql){let args=[];return {bind(...values){args=values;return this;},async first(){return sqlite.prepare(sql).get(...args)||null;},async run(){return sqlite.prepare(sql).run(...args);}};}};
 return {sqlite,db};
}
function route(db,user){return compile('../app/api/account/theme/route.ts',{...helpers,getDb:()=>db,requireUser:async()=>{if(user instanceof Response)throw user;return user;}},'GET,PUT');}
const put=body=>new Request('https://local.test/api/account/theme',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function settingsProjection(user){
 const page=homePageSource();const start=page.indexOf('{view === "settings" && (');const end=page.indexOf('{view === "timetable"',start);assert.ok(start>0&&end>start);
 const projection=component('function SettingsProjection({user}) { return <>'+page.slice(start,end)+'</>; }',{view:'settings',AppearanceSettings:'AppearanceSettings',QrExpirySettings:'QrExpirySettings',TeacherZoomLogins:'TeacherZoomLogins',AdminZoomLogins:'AdminZoomLogins',Button:'Button',Checkbox:'Checkbox',StatusPill:'StatusPill',calendarConnection:null,calendarBusy:false},'SettingsProjection');return elements(projection({user}));
}


test('existing accounts default Light; preference survives a new reader and is isolated by account',async()=>{
 const {db,sqlite}=fixture();try {assert.equal(await helpers.readAccountTheme(db,'admin'),'light');await helpers.saveAccountTheme(db,'admin','dark');assert.equal(await helpers.readAccountTheme(db,'admin'),'dark');assert.equal(await helpers.readAccountTheme(db,'teacher'),'light');await helpers.saveAccountTheme(db,'admin','light');assert.equal(await helpers.readAccountTheme(db,'admin'),'light');}finally{sqlite.close();}
});
test('Main Admin and Teacher can save and restore only their authenticated account preference',async()=>{
 const {db,sqlite}=fixture();try {for(const [id,role] of [['admin','MAIN_ADMIN'],['teacher','TEACHER']]){const api=route(db,{id,role});assert.equal((await api.PUT(put({theme:'dark',accountId:'other'}))).status,200);const response=await api.GET(new Request('https://local.test'));assert.equal(response.headers.get('Cache-Control'),'no-store');assert.equal((await response.json()).theme,'dark');}assert.equal(sqlite.prepare('SELECT count(*) AS n FROM account_preferences').get().n,2);}finally{sqlite.close();}
});
test('Main Admin Teacher View saves the actor account, never the viewed Teacher',async()=>{
 const {db,sqlite}=fixture();try {const api=route(db,{id:'admin',role:'TEACHER',actorRole:'MAIN_ADMIN',teacherId:'viewed-teacher'});await api.PUT(put({theme:'dark'}));assert.equal(await helpers.readAccountTheme(db,'admin'),'dark');assert.equal(await helpers.readAccountTheme(db,'teacher'),'light');for(const [role,actorRole,qrVisible] of [['MAIN_ADMIN','MAIN_ADMIN',false],['TEACHER','TEACHER',true],['TEACHER','MAIN_ADMIN',true]]){const nodes=settingsProjection({role,actorRole,teacherId:'linked-teacher'});assert.equal(nodes.some(node=>node.type==='AppearanceSettings'),true);assert.equal(nodes.some(node=>node.type==='QrExpirySettings'),qrVisible);assert.equal(nodes.some(node=>node.props['aria-labelledby']==='google-calendar-heading'),qrVisible);assert.equal(nodes.some(node=>node.type==='TeacherZoomLogins'),qrVisible);assert.equal(nodes.some(node=>node.type==='AdminZoomLogins'),role==='MAIN_ADMIN'&&actorRole==='MAIN_ADMIN');}}finally{sqlite.close();}
});
test('anonymous requests are rejected without preference reads or writes',async()=>{
 for(const status of [401,403]){const denied=new Response('Denied',{status});const api=route({prepare(){throw Error('must not touch database');}},denied);assert.equal(await api.GET(new Request('https://local.test')),denied);assert.equal(await api.PUT(put({theme:'dark'})),denied);}
});
test('invalid theme and malformed JSON cannot change the saved preference',async()=>{
 const {db,sqlite}=fixture();try {const api=route(db,{id:'teacher'});for(const theme of ['system','DARK',null,{},''])assert.equal((await api.PUT(put({theme}))).status,400);assert.equal((await api.PUT(new Request('https://local.test',{method:'PUT',body:'{'}))).status,400);assert.equal(await helpers.readAccountTheme(db,'teacher'),'light');}finally{sqlite.close();}
});
test('missing additive table defaults Light and rejects saves without changing authentication',async()=>{
 const db={prepare(){throw new Error('no such table: account_preferences');}};assert.equal(await helpers.readAccountTheme(db,'admin'),'light');assert.equal((await route(db,{id:'admin'}).PUT(put({theme:'dark'}))).status,503);
});
test('unrelated database failures remain visible',async()=>{
 const db={prepare(){throw new Error('database unavailable');}};await assert.rejects(helpers.readAccountTheme(db,'admin'),/database unavailable/);
});
test('preference migration enforces supported modes and leaves account records intact',()=>{
 const {sqlite}=fixture();try {assert.throws(()=>sqlite.exec("INSERT INTO account_preferences(account_id,theme) VALUES('admin','system')"),/CHECK/);assert.equal(sqlite.prepare('SELECT count(*) AS n FROM accounts').get().n,2);}finally{sqlite.close();}
});

// Exercise the actual provider hooks, including delayed cross-account responses.
import {component, hooks, elements} from './support/component-runtime.mjs';
function appearanceRuntime() {
 const state=hooks();let current;const requests=[];const context={Provider:'AppearanceContext'};
 const source=readFileSync(new URL('../components/account-theme.tsx',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'');
 const provider=component(source,{createContext:()=>context,useContext:()=>current,useState:state.useState,useRef:state.useRef,useCallback:state.useCallback,useEffect:()=>{},ThemeProvider:'ThemeProvider',Button:'Button',fetch:(url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))},'AccountThemeProvider');
 function render(){state.reset();const tree=provider({children:'content'});current=elements(tree).find(el=>el.type==='AppearanceContext').props.value;return {tree,value:current};}
 return {render,requests};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('provider starts Light and restores saved account theme without reloading',async()=>{
 const runtime=appearanceRuntime();let {tree,value}=runtime.render();assert.equal(tree.props.forcedTheme,'light');value.identify('admin');runtime.requests[0].resolve(Response.json({theme:'dark'}));await settle();({tree,value}=runtime.render());assert.equal(tree.props.forcedTheme,'dark');assert.equal(value.ready,true);const save=value.save('light');assert.equal(runtime.requests[1].options.method,'PUT');assert.deepEqual(JSON.parse(runtime.requests[1].options.body),{theme:'light'});runtime.requests[1].resolve(Response.json({theme:'light'}));await save;assert.equal(runtime.render().tree.props.forcedTheme,'light');
});
test('a delayed previous account response cannot overwrite the current account or signed-out theme',async()=>{
 const runtime=appearanceRuntime();runtime.render().value.identify('admin');runtime.render().value.identify('teacher');runtime.requests[1].resolve(Response.json({theme:'light'}));await settle();runtime.requests[0].resolve(Response.json({theme:'dark'}));await settle();assert.equal(runtime.render().value.theme,'light');runtime.render().value.identify(null);assert.equal(runtime.render().value.theme,'light');assert.equal(runtime.requests.length,2);
});
test('save failure keeps previous appearance and exposes a retryable error',async()=>{
 const runtime=appearanceRuntime();runtime.render().value.identify('teacher');runtime.requests[0].resolve(Response.json({theme:'light'}));await settle();const save=runtime.render().value.save('dark');runtime.requests[1].resolve(Response.json({error:'Storage unavailable'},{status:503}));await save;const value=runtime.render().value;assert.equal(value.theme,'light');assert.equal(value.saving,false);assert.match(value.error,/Storage unavailable/);
});
test('Dark Mode is light gray: saved "dark" maps to the soft class and never turns on dark utilities',()=>{
 const props=appearanceRuntime().render().tree.props;
 assert.deepEqual(props.value,{light:'light',dark:'soft'});assert.equal(props.enableColorScheme,false);
 const css=readFileSync(new URL('../app/globals.css',import.meta.url),'utf8');
 assert.doesNotMatch(css,/html\.dark/);
 const soft=css.slice(css.indexOf('html.soft {'),css.indexOf('}',css.indexOf('html.soft {')));
 const token=name=>soft.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1];
 const light=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.03928?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>{const [hi,lo]=[light(a),light(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05);};
 for(const text of ['foreground','muted-foreground','color-amber-600','color-amber-700','color-orange-700','color-rose-600','color-rose-700','color-red-600','color-red-700'])for(const surface of ['background','card','muted'])assert.ok(contrast(token(text),token(surface))>=4.5,`${text} on ${surface}`);
 const settings=readFileSync(new URL('../components/account-theme.tsx',import.meta.url),'utf8');assert.match(settings,/"Dark Mode"/);
});
test('timetable grid lines follow the Dark Mode border and keep their Light Mode colour',()=>{
 const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
 assert.match(read('../app/globals.css'),/html\.soft \{[^}]*--timetable-line: var\(--border\);/);
 for(const [path,light] of [['../components/teacher-timetable.tsx','rgb(226 232 240 / .8)'],['../components/centre-calendar.tsx','rgb(232 239 247)']]){
  const gradient=read(path).match(/repeating-linear-gradient\([^`"]*/)[0];
  assert.equal(gradient.split(`var(--timetable-line, ${light})`).length-1,2,path);
 }
});
