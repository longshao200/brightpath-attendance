// Capture the real notification HTML with a fake database/transport. No email or provider traffic.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {compile} from '../tests/support/route-runtime.mjs';
import {strip} from '../tests/support/cross-account-runtime.mjs';
import {zoomProviderAccountLabel} from '../lib/zoom-provider-accounts.mjs';
const out=resolve(process.argv[2]??'docs/qa/zoom-booking-email-design');await mkdir(out,{recursive:true});
const source=await readFile('lib/zoom-booking-email.ts','utf8');
let captured;
const notify=compile(strip(source),{
 stagingEmailConfiguration:()=>({baseUrl:'https://brightpath.example.test'}),emailConfigurationIssue:()=>null,zoomProviderAccountLabel,
 deliverEmail:async(_config,message)=>{captured=message;return{id:'local-preview-only'};},
},'return notifyPendingZoomBooking;');
const fixture={class_name:'2026 高二商业【何老师】',teacher_name:'HO SHAOLONG',lesson_type:'REPLACEMENT',lesson_date:'2026-11-05',start_time:'08:31:00',end_time:'11:30:00',provider_account_key:'ZOOM_ACCOUNT_1',admin_email:'admin@example.test'};
async function message(row){captured=null;await notify({prepare:()=>({bind:()=>({first:async()=>row})})},{},'ff21cd8c-5732-4f55-b20c-93e3837021fa');assert.ok(captured);return captured;}
const standard=await message(fixture);await writeFile(resolve(out,'preview.html'),standard.html);
const long=await message({...fixture,class_name:'LongClassName'.repeat(20)+' 高二商业 & <Review>',teacher_name:'TeacherWithALongUnbrokenName'.repeat(5),lesson_type:'EXTRA',provider_account_key:'ZOOM_ACCOUNT_2'});
const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium'});
const results=[],requests=[],errors=[];
try{
 for(const width of [320,375,414,800])for(const variant of ['standard','long','gmail-style-fallback']){
  const page=await browser.newPage({viewport:{width,height:1000},deviceScaleFactor:1});page.on('request',r=>requests.push(r.url()));page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());
  const email=variant==='long'?long:standard;
  await page.setContent(email.html);
  if(variant==='gmail-style-fallback'){
   // Exercise a stricter fallback than Gmail: discard head, media queries and body attributes.
   const body=await page.locator('body').innerHTML();await page.setContent('<!doctype html><html><body style="margin:0">'+body+'</body></html>');
  }
  const link=page.getByRole('link',{name:/Review Booking/});assert.equal(await link.count(),1);
  assert.equal(await link.getAttribute('href'),'https://brightpath.example.test/?zoomBooking=ff21cd8c-5732-4f55-b20c-93e3837021fa&zoomDate=2026-11-05');
  const metrics=await page.evaluate(()=>{
   const columns=[...document.querySelectorAll('.booking-column')].map(e=>({x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y}));
   return{scrollWidth:document.documentElement.scrollWidth,width:innerWidth,columns,font:getComputedStyle(document.querySelector('h1')).fontFamily,button:document.querySelector('a').getBoundingClientRect().toJSON()};
  });
  assert.ok(metrics.scrollWidth<=width,`${width}/${variant} overflows: ${metrics.scrollWidth}`);
  assert.ok(metrics.font.includes('Arial'),'font survives Gmail-style head/body stripping');
  assert.ok(metrics.button.height>=44&&metrics.button.width>=200,'CTA has a generous mobile tap target');
  if(width<=414&&variant!=='gmail-style-fallback')assert.ok(metrics.columns[1].y>metrics.columns[0].y,'mobile fields stack');
  if(width===800||variant==='gmail-style-fallback')assert.equal(metrics.columns[1].y,metrics.columns[0].y,'inline desktop/table fallback stays usable');
  const text=await page.locator('body').innerText();assert.ok(text.includes('Pending Approval'));assert.ok(text.toLowerCase().includes('time (malaysia)'));
  if(variant==='long'){assert.ok(text.includes('Zoom Account 2'));assert.ok(text.includes('<Review>'));assert.equal(await page.locator('img,script').count(),0);}
  if(variant==='standard'&&(width===375||width===800))await page.screenshot({path:resolve(out,width===375?'mobile.png':'desktop.png'),fullPage:true});
  results.push({width,variant,horizontal_overflow:false,button_height:metrics.button.height,passed:true});await page.close();
 }
 assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);
 const report={fixture:'Real notifyPendingZoomBooking HTML; fake database and email delivery; no external requests',checks:results,external_requests:requests.length,page_errors:errors};await writeFile(resolve(out,'render-checks.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await browser.close();}
