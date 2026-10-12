"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

export function QrStudentNamePicker({ students, selected, onSelect, disabled }: {
  students: {englishFullName:string}[]; selected:number|null;
  onSelect:(index:number)=>void; disabled:boolean;
}) {
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState("");
  const panel=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const options=students.map((student,index)=>({...student,index})).filter(student=>student.englishFullName.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useEffect(()=>{
    if(!open)return;
    const viewport=window.visualViewport;
    const fit=()=>{
      if(!panel.current)return;
      const height=viewport?.height??window.innerHeight,top=viewport?.offsetTop??0;
      panel.current.style.height=`${Math.max(0,Math.min(620,height-16))}px`;
      panel.current.style.bottom=`${Math.max(0,window.innerHeight-top-height)}px`;
    };
    fit();viewport?.addEventListener('resize',fit);viewport?.addEventListener('scroll',fit);window.addEventListener('resize',fit);
    return()=>{viewport?.removeEventListener('resize',fit);viewport?.removeEventListener('scroll',fit);window.removeEventListener('resize',fit);};
  },[open]);
  return <div className="mt-3">
    <Sheet open={open} onOpenChange={value=>{setOpen(value);if(value)setQuery("");}}>
      <SheetTrigger asChild><Button ref={trigger} type="button" variant="outline" disabled={disabled||!students.length} aria-label="Select your name" aria-haspopup="dialog" aria-expanded={open} className="h-auto min-h-12 w-full justify-between gap-3 rounded-xl border-slate-300 px-4 py-3 text-left text-base">
        <span className="min-w-0 whitespace-normal break-words">{selected===null?"Choose your name":students[selected]?.englishFullName??"Choose your name"}</span><ChevronDown aria-hidden className="size-5 shrink-0"/>
      </Button></SheetTrigger>
      <SheetContent ref={panel} side="bottom" showCloseButton={false} className="mx-auto h-[min(85dvh,620px)] max-h-[100dvh] max-w-lg gap-3 overflow-hidden rounded-t-3xl border-slate-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]" onOpenAutoFocus={event=>{event.preventDefault();search.current?.focus({preventScroll:true});}} onCloseAutoFocus={event=>{event.preventDefault();trigger.current?.focus({preventScroll:true});}}>
        <div className="mx-auto h-1 w-12 shrink-0 rounded-full bg-slate-300" aria-hidden/>
        <div className="flex shrink-0 items-center justify-between gap-3"><SheetTitle className="text-lg">Select your name</SheetTitle><Button type="button" size="icon" variant="ghost" className="min-h-11 min-w-11" aria-label="Close name selection" onClick={()=>setOpen(false)}><X aria-hidden/></Button></div>
        <SheetDescription className="sr-only">Search this Class’s enrolled students and choose one name. Confirm Attendance on the Check-in page.</SheetDescription>
        <div className="relative shrink-0"><Search aria-hidden className="absolute left-3 top-3.5 size-5 text-slate-400"/><Input ref={search} disabled={disabled} aria-label="Search student name" type="search" value={query} onChange={event=>setQuery(event.target.value)} className="h-12 pl-10 text-base" placeholder="Search student name" autoComplete="off"/></div>
        <fieldset disabled={disabled} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 p-2" aria-label="Enrolled student names">
          {options.map(student=><label key={student.index} className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border p-3 text-base focus-within:ring-2 focus-within:ring-sky-700 ${selected===student.index?'border-sky-600 bg-sky-50':'border-transparent'}`}>
            <input type="radio" name="qr-student-choice" value={student.index} checked={selected===student.index} onClick={()=>setOpen(false)} onKeyDown={event=>{if(event.key===" "||event.key==="Enter"){event.preventDefault();onSelect(student.index);setOpen(false);}}} onChange={()=>{onSelect(student.index);setOpen(false);}} className="size-5 shrink-0 accent-sky-700"/>
            <span className="min-w-0 whitespace-normal break-words leading-6">{student.englishFullName}</span>
          </label>)}
          {!options.length&&<p role="status" className="p-3 text-sm text-slate-500">No matching names. Try another search or ask your teacher for help.</p>}
        </fieldset>
      </SheetContent>
    </Sheet>
    {!students.length&&<p role="status" className="mt-3 text-sm leading-6 text-slate-500">No enrolled students are available. Ask your teacher for help.</p>}
  </div>;
}
