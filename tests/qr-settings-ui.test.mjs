import test from 'node:test';
import assert from 'node:assert/strict';
import {compile,read} from './support/qr-workflow-runtime.mjs';
const source=await read('components/qr-expiry-settings.tsx');
function harness(initial=10){
 const state=[],effects=[];let cursor=0,server=initial,failGet=false,failPost=false;const calls=[];
 const component=compile(source,{
  React:{createElement:(type,props,...children)=>({type,props:props??{},children})},Button:'Button',
  useState:value=>{const index=cursor++;if(!(index in state))state[index]=typeof value==='function'?value():value;return [state[index],value=>{state[index]=value;}];},
  useEffect:fn=>{if(!effects.length)effects.push(fn);},
  fetch:async(url,options)=>{calls.push({url,options});const post=options.method==='POST';if(post&&!failPost)server=JSON.parse(options.body).minutes;return {ok:!(post?failPost:failGet),json:async()=>post&&failPost?{error:'Save failed'}:!post&&failGet?{error:'Load failed'}:{minutes:server}};},
 },'return QrExpirySettings;');
 const render=()=>{cursor=0;return component();};
 const nodes=tree=>tree&&typeof tree==='object'?[tree,...tree.children.flat(Infinity).flatMap(nodes)]:[];
 const control=type=>nodes(render()).find(node=>node.type===type);
 return {render,control,calls,setFailure:(get,post)=>{failGet=get;failPost=post;},mount:async()=>{render();effects[0]();await new Promise(r=>setImmediate(r));},text:()=>JSON.stringify(render()),server:()=>server};
}
test('Settings opening loads saved server value, tracks dirty state and saves confirmed value across remount',async()=>{
 const h=harness(20);await h.mount();assert.equal(h.control('select').props.value,20);assert.equal(h.control('Button').props.disabled,true);
 h.control('select').props.onChange({target:{value:'0'}});assert.match(h.text(),/Unsaved changes/);assert.equal(h.control('Button').props.disabled,false);
 await h.control('Button').props.onClick();await new Promise(r=>setImmediate(r));assert.equal(h.server(),0);assert.match(h.text(),/Saved successfully/);assert.equal(h.control('Button').props.disabled,true);
 const reopened=harness(h.server());await reopened.mount();assert.equal(reopened.control('select').props.value,0);assert.equal(reopened.calls[0].options.cache,'no-store');
 reopened.control('select').props.onChange({target:{value:'5'}});reopened.control('select').props.onChange({target:{value:'0'}});assert.equal(reopened.control('Button').props.disabled,true);
});
test('Failed load cannot overwrite server default; failed save keeps dirty selection for retry',async()=>{
 const h=harness(30);h.setFailure(true,false);await h.mount();assert.match(h.text(),/Load failed/);assert.equal(h.control('select').props.disabled,true);assert.equal(h.control('Button').props.disabled,true);
 const loaded=harness(30);await loaded.mount();loaded.setFailure(false,true);loaded.control('select').props.onChange({target:{value:'0'}});await loaded.control('Button').props.onClick();await new Promise(r=>setImmediate(r));assert.match(loaded.text(),/Save failed/);assert.match(loaded.text(),/Unsaved changes/);assert.equal(loaded.server(),30);assert.equal(loaded.control('Button').props.disabled,false);
});
