import test from 'node:test';
import assert from 'node:assert/strict';
import {zoomRepairFixture} from './support/zoom-repair-runtime.mjs';

const request = {action:'meeting_link',type:'CLASS',classId:'qa-fixed',classSlotId:'qa-zoom-sibling-slot'};

for (const postgres of [false,true]) test(`${postgres?'PostgreSQL':'SQLite'} Class Detail gets the provider-verified join URL of the exact slot meeting`, async t => {
  const h = await zoomRepairFixture(t,postgres), before = await h.identity();
  h.meetings.get('ZOOM_ACCOUNT_2:5151').join_url = 'https://zoom.us/j/5151?pwd=account-two';
  const response = await h.call('ngck','zoom-schedule',request);
  assert.equal(response.status,200,JSON.stringify(response.body));
  assert.deepEqual(response.body,{meetingUrl:'https://zoom.us/j/5151?pwd=account-two',status:'AVAILABLE'});
  assert.deepEqual(h.calls.map(c=>[c.account,c.method]),[['ZOOM_ACCOUNT_2','GET']]);
  assert.deepEqual(await h.identity(),before);
});

test('Class Detail link is refused to outsiders and withheld on a host mismatch', async t => {
  const h = await zoomRepairFixture(t);
  const outsider = await h.call('qa-outsider','zoom-schedule',request);
  assert.equal(outsider.status,404); assert.equal(outsider.body.meetingUrl,null); assert.equal(h.calls.length,0);
  h.meetings.get('ZOOM_ACCOUNT_2:5151').host_id = 'other-host';
  const mismatch = await h.call('ngck','zoom-schedule',request);
  assert.deepEqual(mismatch.body,{meetingUrl:null,status:'UNAVAILABLE'});
});
