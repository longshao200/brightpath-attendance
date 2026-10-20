import {GraduationCap,LogOut,type LucideIcon} from 'lucide-react';

type Item={id:string;label:string;icon:LucideIcon};
export function ApplicationSidebar({items,active,mobileNav,user,onNavigate,onLogout}:{items:Item[];active:string;mobileNav:boolean;user?:{username:string;role:string}|null;onNavigate:(id:string)=>void;onLogout:()=>void}){
 return <aside className={`fixed inset-y-0 left-0 z-40 w-64 border-r border-white/10 bg-[#0e3a5a] text-white transition-transform md:translate-x-0 ${mobileNav?'translate-x-0':'-translate-x-full'}`}>
  <div className="flex h-full flex-col p-5"><div className="flex items-center gap-3 px-2 py-3"><div className="grid size-10 place-items-center rounded-xl bg-white/12"><GraduationCap/></div><div><div className="font-semibold">BrightPath</div><div className="text-xs text-sky-200">Tuition Centre</div></div></div>
   <nav className="mt-8 space-y-1" aria-label="Main navigation">{user?items.map(({id,label,icon:Icon})=><button key={id} onClick={()=>onNavigate(id)} aria-current={active===id?'page':undefined} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition ${active===id?'bg-white text-[#0e3a5a] shadow-sm':'text-sky-100 hover:bg-white/10'}`}><Icon className="size-4"/>{label}</button>):<div aria-hidden className="space-y-4 px-3">{Array.from({length:6},(_,i)=><div key={i} className="h-5 animate-pulse rounded bg-white/10"/>)}</div>}</nav>
   {user&&<div className="mt-auto rounded-2xl bg-white/8 p-3"><div className="text-sm font-semibold">{user.username}</div><div className="mt-1 text-xs text-sky-200">{user.role.replace('_',' ')}</div><button onClick={onLogout} className="mt-3 flex items-center gap-2 text-xs text-sky-100 hover:text-white"><LogOut className="size-3.5"/> Sign Out</button></div>}
  </div>
 </aside>;
}
