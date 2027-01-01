import { appRouteSource } from './support/app-source.mjs';
import { isZoomProviderAccountSelectable } from '../lib/zoom-provider-accounts.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, database, teacher } from './support/route-runtime.mjs';
import { zoomImportOwnershipSelect, zoomImportDisposition, zoomImportMutationId } from '../lib/zoom-import.mjs';
const source = await readFile(new URL('../app/api/zoom-import/route.ts',import.meta.url),'utf8');
function harness(user) {
  const {sqlite,db} = database();
  sqlite.exec("CREATE TABLE recovery_snapshots(entity_type TEXT,entity_id TEXT,snapshot_version INTEGER,restore_status TEXT); ALTER TABLE teachers ADD COLUMN zoom_scheduling_enabled INTEGER DEFAULT 1; INSERT INTO classes VALUES('other','Private Class','outsider','ACTIVE',4,'2026-10-01','20:00','21:00','ZOOM'); CREATE TABLE zoom_class_mappings(provider_account_key TEXT,zoom_meeting_id TEXT,class_id TEXT,disposition TEXT,reconciliation_state TEXT,class_slot_id TEXT); INSERT INTO zoom_class_mappings VALUES('ZOOM_ACCOUNT_1','123','other','LINKED','MATCHED',NULL); CREATE TABLE class_slot_provider_mappings(slot_id TEXT,provider TEXT,provider_account_key TEXT,external_resource_id TEXT)");
  let providerReads=0;
  const auth = source.slice(source.indexOf('async function importUser'),source.indexOf('async function loadProviderAccount'));
  const get = source.slice(source.indexOf('export async function GET')).replaceAll('export ','');
  const funcs = compile(auth + '\n' + get,{
    requireUser:async()=>user,getDb:()=>db,Response,zoomImportOwnershipSelect,zoomImportDisposition,zoomImportMutationId,
    clean:value=>typeof value==='string'?value.trim():'',providerAccount:value=>isZoomProviderAccountSelectable(value)?value:null,

    loadProviderAccount:async(key)=>{providerReads++;return key==='ZOOM_ACCOUNT_1'?[{providerAccountKey:key,meetingId:'123',supported:true}]:[];},
    groupZoomImportCandidates:rows=>rows,zoomProviderAccountLabel:key=>key,schedulesMatch:()=>true,logGetFailure:()=>{},safeError:()=>({error:'error'}),ZoomApiError:class extends Error{},
  },'return {GET,POST};');
  return {sqlite,...funcs,providerReads:()=>providerReads};
}
test('Teachers and Main Admin Teacher View cannot open Import; no Zoom account is read',async()=>{
  for(const user of [teacher('alice'),{...teacher('alice'),actorRole:'MAIN_ADMIN'}]){const h=harness(user);const response=await h.GET(new Request('https://example.test/api/zoom-import'));
    assert.equal(response.status,403);assert.equal((await response.json()).error,'Only the Main Admin can import from Zoom.');assert.equal(h.providerReads(),0);h.sqlite.close();}
});
test('Main Admin preview retains Class identity; unauthenticated roles never read provider accounts',async()=>{
  const h=harness({role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN'});assert.equal((await (await h.GET(new Request('https://example.test'))).json()).meetings[0].classId,'other');h.sqlite.close();
  for(const user of [{role:'STUDENT'},teacher(null)]){const h=harness(user);assert.equal((await h.GET(new Request('https://example.test'))).status,403);assert.equal(h.providerReads(),0);h.sqlite.close();}
});
test('global Ignore rejects Teachers and Main Admin Teacher View before looking up provider mappings',async()=>{
  for(const user of [teacher('alice'),{...teacher('alice'),actorRole:'MAIN_ADMIN'}]){const h=harness(user);const response=await h.POST(new Request('https://example.test',{method:'POST',body:JSON.stringify({action:'ignore',providerAccountKey:'ZOOM_ACCOUNT_1',meetingId:'123'})}));assert.equal(response.status,403);h.sqlite.close();}
});
test('only the Main Admin sees Import and saves an imported Class; the save stays atomic',async()=>{
  const route=await appRouteSource();
  assert.match(route,/if \(importSource && user\.role !== "MAIN_ADMIN"\) return Response\.json\(\{ error: "Only the Main Admin can import from Zoom\." \}, \{ status: 403 \}\)/);
  assert.match(route,/await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
  const ui=await readFile(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8');assert.match(ui,/\{createClassFromZoom && currentUser\?\.role === "MAIN_ADMIN" && <ZoomImport/);
});
