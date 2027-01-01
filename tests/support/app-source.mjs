// Many regression tests slice the Home page or the main API route as text. Both
// are split into modules; these readers join the modules in their original order,
// without the import/export plumbing, so a test does not depend on which file a
// function lives in. Add a module here, in order, when one is split further.
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(`../../${path}`,import.meta.url),'utf8');
const HOME_MODULES=['types.ts','weekly-schedule-editor.tsx','view-helpers.ts','app-client.tsx','recovery-center.tsx','login.tsx','form-controls.tsx','record-dialog.tsx','live-session.tsx','attendance-history.tsx','teacher-edit-dialog.tsx','student-dialogs.tsx','teacher-add-dialog.tsx','class-dialogs.tsx','student-permanent-delete-dialog.tsx','teacher-detail.tsx','schedule-lesson-dialog.tsx','enrolment-dialog.tsx','lesson-dialogs.tsx','class-detail.tsx'].map(name=>`components/home/${name}`);
const ROUTE_MODULES=['request-values.ts','class-relationships.ts','calendar-feedback.ts','access.ts','rosters.ts','occurrences.ts','bootstrap.ts'].map(name=>`lib/app-api/${name}`);
const PUBLIC=new Set(['ZoomSlotRequestHandoff','deriveClassWeekday','GET']);

function join(modules,entry,internal){
  const files=[...modules,entry].map(read),imports=new Map();
  for(const file of files)for(const [,type,clause,from] of file.matchAll(/^import (type )?([^\n]*?) from ["']([^"']+)["'];$/gm)){
    if(from.startsWith(internal))continue;
    const names=/\{(.*)\}/.exec(clause)?.[1].split(',').map(name=>name.trim()).filter(Boolean)??[];
    const entry=imports.get(from)??{fallback:'',names:new Set()};
    entry.fallback||=clause.replace(/,?\s*\{.*\}/,'').trim();
    for(const name of names)entry.names.add(type&&!name.startsWith('type ')?`type ${name}`:name);
    imports.set(from,entry);
  }
  const header=[...imports].map(([from,{fallback,names}])=>`import ${[fallback,names.size?`{ ${[...names].join(', ')} }`:''].filter(Boolean).join(', ')} from "${from}";`);
  const bodies=files.map((file,index)=>{
    const body=file.replace(/^import [^\n]*;\n/gm,'').replace(/^export \{ GET \} from [^\n]*\n/m,'').replace(/^\s*"use client";\n(?:\/\* eslint-disable [^\n]*\n)?/,'');
    return (index<modules.length?body.replace(/^export (?=(?:async )?(?:function|const|class|type) (\w+))/gm,(keyword,name)=>PUBLIC.has(name)?keyword:''):body).trim();
  });
  return `${header.join('\n')}\n\n${bodies.join('\n\n')}\n`;
}

/** app/page.tsx together with components/home/*. */
export const homePageSource=()=>join(HOME_MODULES,'app/page.tsx','@/components/home/');
/** app/api/app/route.ts together with lib/app-api/*. */
export const appRouteSource=()=>join(ROUTE_MODULES,'app/api/app/route.ts','@/lib/app-api/');
/** Read any repository file, joining the two split entries above. */
export const sourceOf=path=>{
  const name=path.replace(/^(?:\.\.?\/)+/,'');
  return name==='app/page.tsx'?homePageSource():name==='app/api/app/route.ts'?appRouteSource():read(name);
};
