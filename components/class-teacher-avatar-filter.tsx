"use client";

import { TeacherAvatar } from "@/components/teacher-color-label";
import type { ClassTeacherOption } from "@/lib/class-teacher-filter";

/** Main Admin and Teacher: tap a Teacher to show just their Classes; tap again or tap All to show every Class. */
export function ClassTeacherAvatarFilter({ options, total, selected, onSelect }: { options: ClassTeacherOption[]; total: number; selected: string; onSelect: (teacherId: string) => void }) {
  const dim = (on: boolean) => (selected === "all" || on ? "opacity-100" : "opacity-45 hover:opacity-80");
  return <div data-class-teacher-filter="true" role="group" aria-label="Filter Classes by Teacher" className="-mx-1 mb-5 flex gap-3 overflow-x-auto px-1 pb-2 pt-2">
    <button type="button" aria-pressed={selected === "all"} onClick={() => onSelect("all")} className={`flex w-16 shrink-0 flex-col items-center gap-1.5 rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${dim(selected === "all")}`}>
      <span className={`grid size-11 place-items-center rounded-full border border-dashed text-xs font-semibold text-slate-600 dark:text-slate-300 ${selected === "all" ? "border-sky-800 ring-2 ring-sky-800 ring-offset-2 dark:ring-offset-slate-950" : "border-slate-400"}`}>All</span>
      <span className="text-[11px] text-slate-500 dark:text-slate-400">{total} classes</span>
    </button>
    {options.map((option) => {
      const on = selected === option.id;
      return <button key={option.id} type="button" title={option.name} aria-label={`${option.name}, ${option.count} ${option.count === 1 ? "Class" : "Classes"}`} aria-pressed={on} onClick={() => onSelect(on ? "all" : option.id)} className={`flex w-16 shrink-0 flex-col items-center gap-1.5 rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${dim(on)}`}>
        <span className="relative">
          <TeacherAvatar color={option.color} name={option.name} size={44} className={on ? "ring-2 ring-sky-800 ring-offset-2 dark:ring-offset-slate-950" : ""} />
          <span className="absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full border bg-white px-1 text-center text-[10px] font-semibold leading-4 text-slate-700 dark:bg-slate-900 dark:text-slate-200">{option.count}</span>
        </span>
        <span className="max-w-16 truncate text-[11px] text-slate-600 dark:text-slate-400">{option.name.split(/\s+/)[0]}</span>
      </button>;
    })}
  </div>;
}
