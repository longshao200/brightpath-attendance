// Local actual Home React + authenticated SQL fixture. No staging/provider I/O.
import { homePageSource } from '../tests/support/app-source.mjs';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {crossAccountFixture,strip} from '../tests/support/cross-account-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
import {sha256} from '../lib/password-security.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE??'playwright');
const root=process.cwd(),out=process.env.QA_OUTPUT_DIR??'/tmp/brightpath-session-performance';
await mkdir(out,{recursive:true});
const cleanup=[],t={after:fn=>cleanup.push(fn)},h=await crossAccountFixture(t),errors=[],requests=[];
const {revokeCurrentSession}=compile(strip(await readFile('lib/server-auth.ts','utf8')),{getDatabase:()=>h.db,sha256},'return {revokeCurrentSession};');
const identifySession=compile(strip(await readFile('app/api/auth/me/route.ts','utf8')),h.auth,'return GET;');
let failApp=false;
await h.exec("INSERT INTO auth_sessions(id,account_id,token_hash,session_version,expires_at)VALUES('qa-expired','qa-junwei',?,1,'2000-01-01')",[await sha256('qa-expired')]);
await h.exec("INSERT INTO auth_sessions(id,account_id,token_hash,session_version,expires_at)VALUES('qa-revoked','qa-outsider',?,1,'2099-01-01')",[await sha256('qa-revoked')]);
await h.exec("UPDATE accounts SET status='DISABLED' WHERE id='qa-outsider'");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const base=execFileSync('git',['show','9a2553d:app/page.tsx'],{encoding:'utf8',maxBuffer:8*1024*1024}),current=await homePageSource();
const bundles={};
for(const variant of ['before','after','me-first']){
 let source=variant==='before'?base:current;
 if(variant==='me-first')source=source.replace('window.setTimeout(() => void load(), 0)', 'window.setTimeout(() => void api("/api/auth/me").then(() => load()), 0)');
 const result=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';import{SessionPresence}from'./lib/session-presence.tsx';createRoot(document.getElementById('root')).render(<SessionPresence.Provider value={document.documentElement.dataset.session==='true'}><Home/></SessionPresence.Provider>);`,resolveDir:root,loader:'tsx'},bundle:true,minify:true,write:false,format:'esm',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'qa-source',setup(b){b.onLoad({filter:/\/app\/page\.tsx$/},()=>({contents:source,loader:'tsx'}));b.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'unused',namespace:'qa'}));b.onLoad({filter:/.*/,namespace:'qa'},()=>({contents:'export default "/unused.mjs";'}));}}]});bundles[variant]=result.outputFiles[0].text;
}
const server=createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.endsWith('.js')){res.setHeader('content-type','application/javascript');return res.end(bundles[url.pathname.slice(1,-3)]);}
 if(url.pathname.startsWith('/api/')){
  requests.push(url.pathname);await pause(150);
  if(url.pathname==='/api/updates'){res.writeHead(503);return res.end();}
  const request=new Request('https://local.test'+req.url,{headers:req.headers});
  if(url.pathname==='/api/auth/logout'){
   res.writeHead(200,{'content-type':'application/json','set-cookie':await revokeCurrentSession(request)});return res.end('{"ok":true}');
  }
  if(url.pathname==='/api/app'&&failApp){res.writeHead(503,{'content-type':'application/json'});return res.end('{"error":"Local QA network failure"}');}
  const response=url.pathname==='/api/auth/me'?await identifySession(request):await h.callRequest(request);
  res.writeHead(response.status,Object.fromEntries(response.headers));return res.end(Buffer.from(await response.arrayBuffer()));
 }
 const present=Boolean(req.headers.cookie?.match(/(?:^|;\s*)brightpath_session=[^;]+/));
 res.setHeader('cache-control','private, no-store');res.setHeader('content-type','text/html');res.end(`<html data-session="${present}"><body><div id="root"></div><script type="module" src="/${url.searchParams.get('variant')??'after'}.js"></script></body></html>`);
 }catch(error){errors.push(error.stack);res.writeHead(500);res.end('{}');}});
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});cleanup.push(()=>browser.close());
 const rows=[];
 for(const variant of ['before','after','me-first'])for(const visitor of ['new','returning','expired','revoked']){
  if(variant==='me-first'&&visitor!=='returning')continue;
  for(let run=0;run<4;run++){
   const context=await browser.newContext();await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   if(visitor!=='new')await context.addCookies([{name:'brightpath_session',value:visitor==='returning'?h.cookies.junwei.split('=')[1]:`qa-${visitor}`,url:origin,httpOnly:true,sameSite:'Lax'}]);
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack));const start=requests.length;
   await page.addInitScript(()=>{new MutationObserver(()=>{if(window.__readyMs)return;const ready=[...document.querySelectorAll('button')].some(b=>['Sign In','Sign Out'].includes(b.textContent.trim())&&!b.disabled);if(ready)window.__readyMs=performance.now();}).observe(document,{subtree:true,childList:true,characterData:true});});
   await page.goto(`${origin}/?variant=${variant}`,{waitUntil:'domcontentloaded'});
   const ready=visitor==='returning'?page.getByRole('button',{name:'Sign Out',exact:true}):page.getByRole('button',{name:'Sign In',exact:true});await ready.first().waitFor({timeout:20000});
   const ms=await page.evaluate(()=>window.__readyMs);assert.ok(ms>0);rows.push({variant,visitor,run,warmup:run===0,readyMs:Math.round(ms),requests:requests.slice(start)});
   if(visitor!=='returning')assert.equal(await page.getByRole('button',{name:'Sign Out',exact:true}).count(),0);
   await context.close();
  }
 }
 // Exercise the actual Home Retry and Sign Out UI against the same real auth SQL.
 const context=await browser.newContext();await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 await context.addCookies([{name:'brightpath_session',value:h.cookies.ngck.split('=')[1],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack));failApp=true;
 await page.goto(`${origin}/?variant=after`);await page.getByText('BrightPath is temporarily unavailable',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Sign Out',exact:true}).count(),0);
 failApp=false;await page.getByRole('button',{name:'Retry',exact:true}).click();await page.getByRole('button',{name:'Sign Out',exact:true}).waitFor();
 await page.getByRole('button',{name:'Sign Out',exact:true}).click();await page.getByRole('button',{name:'Sign In',exact:true}).waitFor();
 await page.reload();await page.getByRole('button',{name:'Sign In',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Sign Out',exact:true}).count(),0);await context.close();
 assert.deepEqual(errors,[]);
 const summary=[];for(const variant of ['before','after','me-first'])for(const visitor of ['new','returning','expired','revoked']){const samples=rows.filter(r=>r.variant===variant&&r.visitor===visitor&&!r.warmup);if(!samples.length)continue;const values=samples.map(r=>r.readyMs).sort((a,b)=>a-b);summary.push({variant,visitor,medianMs:values[1],minMs:values[0],maxMs:values[2],requests:samples[0].requests});}
 await writeFile(`${out}/measurements.json`,JSON.stringify({conditions:'Local Chromium; actual minified production-mode Home bundle; actual app/auth SQL fixture (including expired session and disabled account); cold browser contexts; same 150ms delay per API request; one warmup + three measured runs; DOM observer records first enabled Sign In/Sign Out button; no staging/provider I/O. Server HTML supplies the same cookie-presence boolean as RootLayout; this runner does not measure vinext SSR or real network/DB latency.',rows,summary,browserChecks:['network failure hides Dashboard','Retry restores valid session','Sign Out revokes session','reload after Sign Out stays signed out'],errors},null,2));console.log(JSON.stringify({out,summary},null,2));
}finally{server.close();for(const fn of cleanup.reverse())await fn();}
