import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {fileURLToPath} from 'node:url';
/** Test-only private transport adapter. No production HTTP publication endpoint. */
export async function updatesWorkerd(t){
 const root=fileURLToPath(new URL('../../',import.meta.url));
 const code=`import {TeacherUpdates} from './lib/teacher-updates-object.ts';export {TeacherUpdates};export default {async fetch(r,env){const u=new URL(r.url);const stub=env.TEACHER_UPDATES.getByName(u.searchParams.get('account')||'qa');if(u.pathname==='/publish'){const b=await r.json();await stub.notify(b.scopes,b.committedAt,b.mutationId);return Response.json({ok:true});}return stub.fetch(new Request('https://private/subscribe',{headers:{upgrade:'websocket','x-brightpath-lease-until':String(Date.now()+Number(u.searchParams.get('lease')||60000))}}));}};`;
 const result=await build({stdin:{contents:code,resolveDir:root},bundle:true,format:'esm',platform:'browser',external:['cloudflare:workers'],write:false});
 const mf=new Miniflare({modules:true,script:result.outputFiles[0].text,compatibilityDate:'2026-05-15',durableObjects:{TEACHER_UPDATES:{className:'TeacherUpdates',useSQLite:true}}});
 t.after(()=>mf.dispose());return mf;
}
