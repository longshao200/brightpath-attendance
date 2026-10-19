import { updateScopes } from './teacher-update-scopes.mjs';
const allScopes=['app','attendance','zoom'];
const passiveReasons=new Set(['focus','visible','fallback','reconnect','subscribe']);
export const isPassiveUpdate=event=>passiveReasons.has(event?.reason)&&!event?.cursorChanged;
export function createUpdateClient({url,Socket,visible=()=>true,onVisibility=()=>()=>{},onFocus=()=>()=>{},clock=()=>Date.now(),setTimer=setTimeout,clearTimer=clearTimeout,uuid=()=>crypto.randomUUID(),fallbackMs=30000}={}) {
 const subscribers=new Set(),ownMutations=new Map(),peerDuringWrites=new Set();
 let socket=null,retry=null,healing=null,renewal=null,attempt=0,epoch='',revision=-1,activeWrites=0,disposed=false,renewing=false;
 const emit=event=>{for(const fn of subscribers){try{fn(event);}catch{console.error("brightpath_update_consumer_failed");}}};
 const health=status=>emit({type:'health',status});
 const reconcile=(reason,details={})=>{if(visible())emit({type:'invalidate',scopes:allScopes,reason,...details});};
 const stop=(keepHealing=false)=>{clearTimer(retry);if(!keepHealing){clearTimer(healing);healing=null;}clearTimer(renewal);const old=socket;socket=null;old?.close(1000,'Inactive');};
 const heal=()=>{if(healing===null&&subscribers.size&&visible())healing=setTimer(()=>{healing=null;reconcile('fallback');heal();},fallbackMs);};
 function connect(){
  if(disposed||!subscribers.size||!visible()||socket)return;
  let current;
  try{current=new Socket(url());}catch{renewing=false;health('disconnected');retry=setTimer(connect,Math.min(8000,500*2**attempt++));return;}
  socket=current;
  current.onopen=()=>{if(socket!==current)return;attempt=0;health('connected');heal();renewal=setTimer(()=>{stop(true);renewing=true;connect();heal();},55000);};
  current.onmessage=event=>{
   if(socket!==current)return;
   if(event.data==='pong')return;
   let message;try{message=JSON.parse(event.data);}catch{return;}
   if(!['ready','changed'].includes(message.type)||typeof message.epoch!=='string'||!Number.isSafeInteger(message.revision)||message.revision<0)return;
   const domains=Array.isArray(message.scopes)?message.scopes.filter(value=>allScopes.includes(value)):[];
   if(message.type==='ready'){
    const unchanged=message.epoch===epoch&&message.revision===revision,planned=renewing,cursorChanged=Boolean(epoch)&&!unchanged;renewing=false;
    epoch=message.epoch;revision=message.revision;if(!planned||!unchanged)reconcile('reconnect',{cursorChanged});return;
   }
   if(message.epoch!==epoch||message.revision<=revision)return;
   const gap=message.revision>revision+1;revision=message.revision;
   for(const [id,expires] of ownMutations)if(expires<clock())ownMutations.delete(id);
   if(ownMutations.has(message.mutationId))return;
   const scopes=gap?allScopes:domains;
   if(!scopes.length)return;
   if(activeWrites)for(const scope of scopes)peerDuringWrites.add(scope);
   emit({type:'invalidate',scopes,reason:gap?'gap':'notification',committedAt:message.committedAt,receivedAt:clock()});
  };
  const reconnect=()=>{
   if(socket!==current)return;
   socket=null;renewing=false;clearTimer(renewal);health('disconnected');heal();
   if(visible()&&subscribers.size)retry=setTimer(connect,Math.min(8000,500*2**attempt++));
  };
  current.onclose=reconnect;
  current.onerror=()=>{if(socket!==current)return;current.close();reconnect();};
 }
 const visibility=()=>{if(!visible()){renewing=false;stop();return;}reconcile('visible');connect();heal();};
 const removeVisibility=onVisibility(visibility),removeFocus=onFocus(()=>{reconcile('focus');connect();});
 return {
  subscribe(fn){subscribers.add(fn);connect();heal();if(socket?.readyState===1){fn({type:"health",status:"connected"});fn({type:"invalidate",scopes:allScopes,reason:"subscribe"});}return()=>{subscribers.delete(fn);if(!subscribers.size)stop();};},
  mutation(path,init){
   let action;try{action=JSON.parse(init?.body??'{}').action;}catch{return null;}
   if(init?.method!=='POST'||!updateScopes(path.split('?')[0],action).length)return null;
   const id=uuid();ownMutations.set(id,clock()+120000);activeWrites++;
   let completed=false;
   return{id,done(){if(completed)return;completed=true;activeWrites--;if(!activeWrites&&peerDuringWrites.size){emit({type:'invalidate',scopes:[...peerDuringWrites],reason:'peer-during-write'});peerDuringWrites.clear();}}};
  },
  dispose(){disposed=true;stop();subscribers.clear();removeVisibility();removeFocus();},
 };
}
let singleton;
function browserClient(){
 if(!singleton)singleton=createUpdateClient({url:()=>`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/api/updates`,Socket:WebSocket,visible:()=>document.visibilityState==='visible',onVisibility:fn=>{document.addEventListener('visibilitychange',fn);return()=>document.removeEventListener('visibilitychange',fn);},onFocus:fn=>{window.addEventListener('focus',fn);return()=>window.removeEventListener('focus',fn);}});
 return singleton;
}
export const subscribeTeacherUpdates=fn=>browserClient().subscribe(fn);
export const beginUpdateMutation=(path,init)=>typeof window==='undefined'?null:browserClient().mutation(path,init);

/** Coalesce bursts and serialize authority reads; invalidation happens immediately. */
export function createUpdateRefresh(read,{invalidate=()=>{},onError=()=>{},setTimer=setTimeout,clearTimer=clearTimeout,delayMs=20,visible=()=>typeof document==='undefined'||document.visibilityState==='visible'}={}){
 const pending=new Set();let running=false,timer=null,stopped=false,lastEvent=null,controller=null,failures=0,activeScopes=[];
 const drain=async()=>{
  timer=null;if(stopped||running||!pending.size||!visible())return;
  running=true;const scopes=[...pending];activeScopes=scopes;pending.clear();const event=lastEvent;lastEvent=null;
  controller=new AbortController();const current=controller;
  try{await read(scopes,{...event,signal:current.signal});failures=0;}
  catch(error){if(!current.signal.aborted){for(const scope of scopes)pending.add(scope);failures++;onError(error);}}
  finally{running=false;activeScopes=[];if(controller===current)controller=null;if(pending.size&&!stopped&&visible())timer=setTimer(drain,failures?Math.min(8000,250*2**(failures-1)):0);}
 };
 return{request(event){
  if(stopped||event.type!=='invalidate')return;
  const passive=isPassiveUpdate(event);
  // Focus/visibility/lease/fallback checks are requests for freshness, not
  // evidence that the in-flight snapshot is stale. Join covered scopes.
  for(const scope of event.scopes??[])if(!passive||!running||!activeScopes.includes(scope))pending.add(scope);
  if(!pending.size)return;
  if(!passive||!lastEvent||isPassiveUpdate(lastEvent))lastEvent=event;
  if(!passive)invalidate();
  if(running&&!passive){for(const scope of activeScopes)pending.add(scope);controller?.abort();}
  else if(!running&&timer!==null&&failures){clearTimer(timer);timer=null;failures=0;}
  if(!running&&timer===null)timer=setTimer(drain,delayMs);
 },dispose(){stopped=true;pending.clear();clearTimer(timer);controller?.abort();}};
}
