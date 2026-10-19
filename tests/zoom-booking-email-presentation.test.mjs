import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
const source=await readFile(new URL('../lib/zoom-booking-email.ts',import.meta.url),'utf8');
const render=compile(strip(source),{},'return zoomBookingEmailHtml;');
const details=[['Class','2026 高二商业【何老师】'],['Teacher','HO SHAOLONG'],['Booking Type','REPLACEMENT'],['Date','2026-11-05'],['Time','08:31–11:30 (Malaysia time)'],['Zoom Account','Zoom Account 1']];
const url='https://brightpath.example.test/?zoomBooking=ff21cd8c-5732-4f55-b20c-93e3837021fa&zoomDate=2026-11-05';

test('branded email includes complete, readable approval details and a login-only review CTA',()=>{
 const html=render(details,url);
 for(const text of ['BrightPath','New Zoom Booking Request','Pending Approval','2026 高二商业【何老师】','HO SHAOLONG','Replacement','05 Nov 2026','Time (Malaysia)','08:31–11:30','Zoom Account 1','Review Booking','Sign in to BrightPath as Main Admin to Approve or Reject.','This email is notification only.','Automated notification · Please do not reply'])assert.ok(html.includes(text),text);
 const links=[...html.matchAll(/<a\s+href="([^"]+)"/g)];assert.equal(links.length,1);assert.equal(links[0][1].replaceAll('&amp;','&'),url);
 assert.doesNotMatch(html,/href="[^"]*(?:approve|reject|token)=/i);
 assert.ok(Buffer.byteLength(html,'utf8')<50_000,'ordinary email remains comfortably below Gmail clipping size');
});

test('email has inline table/button fallbacks, viewport and optional mobile stacking without external assets',()=>{
 const html=render(details,url);
 assert.match(html,/<!doctype html>/i);assert.match(html,/<html lang="en"/);assert.match(html,/name="viewport"/);
 assert.match(html,/role="presentation"/);assert.match(html,/max-width:640px/);assert.match(html,/@media screen and \(max-width:480px\)/);
 assert.match(html,/\.booking-column\s*\{\s*display:block !important; width:100% !important/);
 assert.match(html,/<td[^>]*bgcolor="#193f75"[^>]*style="[^"]*background-color:#193f75/);
 assert.match(html,/<a[^>]*style="[^"]*display:block[^"]*background|<td[^>]*bgcolor="#2563a6"/);
 assert.match(html,/mso-padding-alt:/);assert.match(html,/\[if mso\]/);
 assert.doesNotMatch(html,/<(?:script|img|svg|iframe|link|form)\b|@import|display:\s*(?:flex|grid)|url\(/i);
});

test('every booking field and review attribute stays escaped, including invalid date fallback',()=>{
 const input=details.map(([key])=>[key,'"><img src=x onerror=alert(1)> & \'']);
 const html=render(input,url+'" onclick="alert(1)');
 assert.doesNotMatch(html,/<img|<script|" onclick="/i);assert.ok(html.includes('&lt;img'));assert.ok(html.includes('&amp;'));assert.ok(html.includes('&#39;'));
 assert.ok(html.includes('&quot; onclick=&quot;alert(1)'));
});

for(const type of ['EXTRA','FUTURE_APPROVAL_TYPE'])test(`presentation preserves ${type} booking data without restricting future types`,()=>{
 const input=details.map(([key,value])=>[key,key==='Booking Type'?type:value]);
 assert.ok(render(input,url).includes(type==='EXTRA'?'Extra':type));
});
