import type { ReactNode } from "react";
import { teacherLabelColorFromHex, type TeacherLabelColor } from "@/lib/teacher-label-colors";

const SIZES = {
  sm: "px-1.5 py-0.5 text-[11px]",
  md: "px-2 py-0.5 text-sm",
  xs: "px-1 text-[8px] leading-3",
} as const;

export function TeacherColorLabel({ color, children, size = "md", className = "", title }: { color: TeacherLabelColor; children: ReactNode; size?: keyof typeof SIZES; className?: string; title?: string }) {
  return <span
    data-teacher-color-label
    data-teacher-color={color.known ? color.background : "fallback"}
    title={title}
    className={`inline-block max-w-full truncate rounded border align-middle font-medium ${SIZES[size]} ${className}`}
    style={{ backgroundColor: color.background, borderColor: color.border, color: color.text }}
  >{children}</span>;
}

export function TeacherChips({ members, compact = false }: { members: import("@/lib/teacher-label-colors").TeacherChip[]; compact?: boolean }) {
  const label = members.map(member => member.name).join(", ");
  return <span title={label} aria-label={label} className={compact ? "flex min-w-0 gap-0.5" : "flex min-w-0 flex-wrap gap-1"}>
    {members.map(member => <TeacherColorLabel key={member.id} color={member.color} title={member.name}
      className={compact ? "min-w-0 shrink" : ""} size={compact ? "xs" : "sm"}>{member.name}</TeacherColorLabel>)}
  </span>;
}

export function DraftTeachers({ ids, teachers }: { ids: string[]; teachers: Record<string, unknown>[] }) {
  const members = ids.map(id => {
    const teacher = teachers.find(row => row.id === id);
    return { id, name: String(teacher?.english_name ?? "Teacher"), color: teacherLabelColorFromHex(teacher?.label_color) };
  });
  return members.length ? <TeacherChips members={members} /> : null;
}
