"use client";

import { CalendarCheck2, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { lessonCalendarStatusLabel } from "@/lib/lesson-calendar-state.mjs";

export function LessonTeacherBadge({ name, color }: { name: string; color?: import("@/lib/teacher-label-colors").TeacherLabelColor }) {
  if (color) return <span className="max-w-full break-words rounded-md border px-2 py-1 text-xs font-semibold" style={{ backgroundColor: color.background, borderColor: color.border, color: color.text }}>{name}</span>;
  return <span className="inline-flex max-w-full items-center rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">{name}</span>;
}

export function LessonCalendarIndicator({ status, canRetry = false, processing = false, disabled = false, onRetry, recipients = [] }: {
  status: unknown; canRetry?: boolean; processing?: boolean; disabled?: boolean; onRetry?: () => void;
  recipients?: Array<{ name: string; status: string }>;
}) {
  const value = String(status ?? "OFF");
  const pending = processing || value === "PENDING";
  const retryable = ["FAILED", "PARTIAL_FAILED"].includes(value);
  // An enabled switch or missing connection is not evidence of an in-flight request.
  if (!pending && (value !== "SYNCED" && !retryable || retryable && !canRetry)) return null;
  const label = processing ? "Calendar syncing" : pending ? "Calendar pending" : retryable ? "Retry Lesson Calendar" : "Calendar synced";
  const detail = recipients.map(recipient => `${recipient.name}: ${lessonCalendarStatusLabel(recipient.status)}`).join("; ");
  const icon = pending ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin"/> : retryable ? <RefreshCw aria-hidden="true" className="size-4"/> : <CalendarCheck2 aria-hidden="true" className="size-4"/>;
  return <TooltipProvider><Tooltip><TooltipTrigger asChild>
    {canRetry && (retryable || pending) ? <Button type="button" size="icon" variant="ghost" aria-label={label} aria-busy={pending} disabled={disabled || pending} onClick={onRetry} className="size-8 shrink-0 rounded-full text-slate-500 hover:text-sky-700">{icon}</Button>
      : <span role="status" tabIndex={0} aria-label={pending ? label : retryable ? lessonCalendarStatusLabel(value) : label} className={`inline-flex size-8 shrink-0 items-center justify-center ${value === "SYNCED" && !pending ? "text-emerald-600" : "text-slate-500"}`}>{icon}</span>}
  </TooltipTrigger><TooltipContent>{label}{detail && <span className="mt-1 block">{detail}</span>}</TooltipContent></Tooltip></TooltipProvider>;
}
