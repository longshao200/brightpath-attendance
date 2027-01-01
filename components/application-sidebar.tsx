"use client";

import {useCallback,useEffect,useRef,useSyncExternalStore} from 'react';
import {GraduationCap,LogOut,Menu,PanelLeft,X,type LucideIcon} from 'lucide-react';

type Item={id:string;label:string;icon:LucideIcon};
const WIDTH_KEY='brightpath-nav-width';
const widthListeners=new Set<()=>void>();
let memoryWidth='auto';
function readWidth(){try{return window.localStorage.getItem(WIDTH_KEY)??memoryWidth;}catch{return memoryWidth;}}
function subscribeWidth(listener:()=>void){widthListeners.add(listener);window.addEventListener('storage',listener);return()=>{widthListeners.delete(listener);window.removeEventListener('storage',listener);};}
function saveWidth(value:string){memoryWidth=value;try{window.localStorage.setItem(WIDTH_KEY,value);}catch{/* Private browsing: keep the choice for this page only. */}widthListeners.forEach(listener=>listener());}

/**
 * One navigation for every screen size: full sidebar on desktop, icon rail on tablets
 * (or by choice), and a drawer plus bottom tab bar on phones. Widths live in globals.css
 * (.app-nav / .app-main), so page content follows the sidebar without extra state.
 */
export function ApplicationSidebar({items,active,mobileNav,user,onNavigate,onLogout,onClose}:{items:Item[];active:string;mobileNav:boolean;user?:{username:string;role:string}|null;onNavigate:(id:string)=>void;onLogout:()=>void;onClose?:()=>void}){
 const width=useSyncExternalStore(subscribeWidth,readWidth,()=>'auto');
 const drawer=useRef<HTMLElement>(null);
 const close=useCallback(()=>onClose?.(),[onClose]);
 const closeRef=useRef(close);
 useEffect(()=>{closeRef.current=close;},[close]);
 // Phone drawer: focus moves in, Escape closes, the page behind does not scroll, focus returns.
 useEffect(()=>{
  if(!mobileNav)return;
  const opener=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  const frame=requestAnimationFrame(()=>drawer.current?.querySelector<HTMLElement>('[aria-current="page"],button')?.focus());
  const keys=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){closeRef.current();return;}
   if(event.key!=='Tab'||!drawer.current)return;
   const stops=[...drawer.current.querySelectorAll<HTMLElement>('button')].filter(node=>node.offsetParent!==null);
   const first=stops[0],last=stops.at(-1);
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  };
  // A phone rotated to tablet width no longer shows the drawer, so release the page.
  const wide=window.matchMedia('(min-width: 768px)'),release=()=>{if(wide.matches)closeRef.current();};
  document.addEventListener('keydown',keys);wide.addEventListener('change',release);
  return()=>{cancelAnimationFrame(frame);document.body.style.overflow=overflow;document.removeEventListener('keydown',keys);wide.removeEventListener('change',release);if(opener?.isConnected)opener.focus();};
 },[mobileNav]);
 const toggleWidth=()=>{const rail=(drawer.current?.getBoundingClientRect().width??0)<150;saveWidth(rail?'full':'rail');};
 const index=items.findIndex(item=>item.id===active);
 return <>
  <div className="app-nav-backdrop md:hidden" data-open={mobileNav||undefined} aria-hidden="true" onClick={close}/>
  <aside ref={drawer} className="app-nav" data-open={mobileNav||undefined} data-width={width}>
   <div className="app-nav-brand"><div className="app-nav-logo"><GraduationCap/></div><div className="app-nav-text"><div className="font-semibold tracking-tight">BrightPath</div><div className="text-xs text-sky-200/90">Tuition Centre</div></div>
    <button type="button" className="app-nav-icon-button ml-auto md:hidden" aria-label="Close navigation" onClick={close}><X className="size-5"/></button></div>
   <nav className="app-nav-list" aria-label="Main navigation">{user?<>
    {index>=0&&<span aria-hidden="true" className="app-nav-marker" style={{'--nav-index':index} as React.CSSProperties}/>}
    {items.map(({id,label,icon:Icon})=><button type="button" key={id} title={label} onClick={()=>onNavigate(id)} aria-current={active===id?'page':undefined} className="app-nav-item"><Icon className="size-[18px] shrink-0"/><span className="app-nav-text">{label}</span></button>)}
   </>:<div aria-hidden className="space-y-4 px-3">{Array.from({length:6},(_,i)=><div key={i} className="h-5 animate-pulse rounded bg-white/10"/>)}</div>}</nav>
   <button type="button" className="app-nav-item app-nav-width hidden md:flex" aria-label="Resize navigation" title="Resize navigation" onClick={toggleWidth}><PanelLeft className="size-[18px] shrink-0"/><span className="app-nav-text">Collapse</span></button>
   {user&&<div className="app-nav-user"><div className="app-nav-text min-w-0"><div className="truncate text-sm font-semibold" title={user.username}>{user.username}</div><div className="mt-0.5 text-xs text-sky-200/90">{user.role.replace('_',' ')}</div></div><button type="button" onClick={onLogout} title="Sign Out" className="app-nav-signout"><LogOut className="size-4 shrink-0"/><span className="app-nav-text">Sign Out</span></button></div>}
  </aside>
 </>;
}

const TAB_IDS=['dashboard','timetable','classes','attendance'];
const TAB_LABELS:Record<string,string>={dashboard:'Home',timetable:'Timetable',classes:'Classes',attendance:'Attendance'};
/** Phones only: the four daily screens within thumb reach; More opens the full navigation. */
export function MobileTabBar({items,active,onNavigate,onMore}:{items:Item[];active:string;onNavigate:(id:string)=>void;onMore:()=>void}){
 const tabs=TAB_IDS.flatMap(id=>items.filter(item=>item.id===id));
 return <nav className="app-tabs md:hidden" aria-label="Quick navigation">
  {tabs.map(({id,icon:Icon})=><button type="button" key={id} aria-current={active===id?'page':undefined} onClick={()=>onNavigate(id)}><span><Icon className="size-5"/></span>{TAB_LABELS[id]}</button>)}
  <button type="button" data-active={!TAB_IDS.includes(active)||undefined} onClick={onMore}><span><Menu className="size-5"/></span>More</button>
 </nav>;
}
