/** Serialized Note saves with a compare-and-save base; remote reads preserve drafts. */
export function createLiveNoteDraft(initial,{send,onValue=()=>{},onConflict=()=>{}}){
 let base=String(initial??''),value=base,version=0,dirty=false,remote=null,pending=null,pendingValue=null;
 const state=()=>({value,base,dirty,conflict:remote!==null,remote});
 const conflict=latest=>{remote=String(latest??'');onConflict(remote);};
 return {
  state,
  change(next){value=String(next);version++;dirty=true;onValue(value);},
  receive(next){
   const saved=String(next??'');
   if(!dirty){base=saved;value=saved;onValue(saved);return;}
   if(saved!==base&&saved!==pendingValue)conflict(saved);
  },
  useRemote(){if(remote===null)return;value=base=remote;remote=null;version++;dirty=false;onValue(value);onConflict(null);},
  keepDraft(){if(remote===null)return;base=remote;remote=null;onConflict(null);},
  async save(){
   if(remote!==null)throw new Error('Lesson Note changed elsewhere. Review the latest saved Note; your draft was kept.');
   if(!dirty)return;
   if(pending){await pending;return this.save();}
   const wanted=value,sentVersion=version;pendingValue=wanted;
   pending=send(wanted,base).then(result=>{
    base=String(result.lessonNote??'');
    if(sentVersion===version&&remote===null){value=base;dirty=false;onValue(value);}
   }).catch(error=>{
    const detail=error?.data??error?.body;
    if(detail?.code==='LESSON_NOTE_CONFLICT'){
     const latest=String(detail.lessonNote??'');
     if(latest===value){base=value;dirty=false;remote=null;onConflict(null);return;}
     conflict(latest);
    }
    throw error;
   }).finally(()=>{pending=null;pendingValue=null;});
   await pending;
   if(dirty&&remote===null)return this.save();
  },
 };
}
