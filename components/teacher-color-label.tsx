import type { ReactNode } from "react";
import type { TeacherLabelColor } from "@/lib/teacher-label-colors";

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
