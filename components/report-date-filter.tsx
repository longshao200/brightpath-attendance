"use client";

import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type ReportPeriod = "week" | "month" | "custom";

function shiftDate(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function dateWeek(value: string) {
  const day = new Date(`${value}T00:00:00Z`).getUTCDay();
  const start = shiftDate(value, -((day + 6) % 7));
  return { start, end: shiftDate(start, 6) };
}

export function ReportDateFilter({ monthOnly, today, label, period, month, start, end, onPeriodChange, onMonthChange, onStartChange, onEndChange, context = "report", onClearDates, onQuickDateChange, onRangeChange }: {
  context?: "report" | "history";
  onClearDates?: () => void;
  onQuickDateChange?: (choice: "today" | "week" | "month") => void;
  onRangeChange?: (start: string, end: string) => void;
  monthOnly: boolean; today: string; label: string; period: ReportPeriod; month: string; start: string; end: string;
  onPeriodChange: (period: ReportPeriod) => void; onMonthChange: (month: string) => void;
  onStartChange: (date: string) => void; onEndChange: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedPeriod = monthOnly ? "month" : period;
  function changeRange(from: string, to: string) {
    if (onRangeChange) onRangeChange(from, to);
    else { onStartChange(from); onEndChange(to); }
  }
  function quick(choice: "today" | "week" | "month") {
    if (onQuickDateChange) onQuickDateChange(choice);
    else if (choice === "today") { changeRange(today, today); onPeriodChange("custom"); }
    else if (choice === "week") onPeriodChange("week");
    else { onMonthChange(today.slice(0, 7)); if (!monthOnly) onPeriodChange("month"); }
    setOpen(false);
  }
  const navigable = selectedPeriod === "month" || Boolean(start && end && start <= end);
  function navigate(offset: number) {
    if (selectedPeriod === "month") {
      const [year, number] = month.split("-").map(Number);
      onMonthChange(new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7));
    } else if (navigable) {
      const days = selectedPeriod === "week" ? 7 : Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
      changeRange(shiftDate(start, offset * days), shiftDate(end, offset * days));
    }
  }
  return <div data-date-filter={context} className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 sm:flex sm:w-auto sm:flex-wrap">
    <Button size="sm" variant="outline" aria-pressed={monthOnly ? month === today.slice(0, 7) : start === today && end === today} onClick={() => quick(monthOnly ? "month" : "today")}>{monthOnly ? "This Month" : "Today"}</Button>
    <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 sm:flex-none">
      <Button size="icon-xs" variant="ghost" aria-label={`Previous ${context} ${selectedPeriod === "custom" ? "period" : selectedPeriod}`} disabled={!navigable} onClick={() => navigate(-1)}><ChevronLeft className="size-4"/></Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><Button size="sm" variant="ghost" className="min-w-0 flex-1 px-2 sm:max-w-64" title={label} aria-label={monthOnly ? "Choose schedule month" : `Choose ${context} period`}>
          <CalendarDays className="size-4 shrink-0"/><span className="truncate tabular-nums">{label}</span>
        </Button></PopoverTrigger>
        <PopoverContent align="end" className="w-[min(23rem,calc(100vw-2rem))] p-3">
          <div className="flex gap-3">
            {!monthOnly && <div className="flex shrink-0 flex-col items-start gap-1 border-r pr-2" aria-label={`Quick ${context} dates`}>
              <Button size="sm" variant="ghost" onClick={() => quick("week")}>This Week</Button>
              <Button size="sm" variant="ghost" onClick={() => quick("month")}>This Month</Button>
              <Button size="sm" variant="ghost" aria-pressed={period === "custom"} onClick={() => onPeriodChange("custom")}>Custom</Button>
              {onClearDates && <Button size="sm" variant="ghost" aria-pressed={!start && !end} onClick={() => { onClearDates(); setOpen(false); }}>All Dates</Button>}
            </div>}
            <div className="min-w-0 flex-1 space-y-3">
              {selectedPeriod === "month" && <Input aria-label={monthOnly ? "Schedule month" : context === "history" ? "History month" : "Report month"} type="month" value={month} onChange={(event) => { if (event.target.value) onMonthChange(event.target.value); }} className="min-w-0 w-full px-2 text-sm"/>}
              {selectedPeriod === "week" && <Input aria-label={`Choose ${context} week`} type="date" value={start} onChange={(event) => { if (event.target.value) { const week = dateWeek(event.target.value); changeRange(week.start, week.end); } }} className="min-w-0 w-full px-2 text-sm"/>}
              {selectedPeriod === "custom" && <div className="space-y-2">
                <label className="block text-xs">From<Input type="date" value={start} onChange={(event) => onStartChange(event.target.value)} className="min-w-0 w-full"/></label>
                <label className="block text-xs">To<Input type="date" value={end} onChange={(event) => onEndChange(event.target.value)} className="min-w-0 w-full"/></label>
              </div>}
            </div>
          </div>
        </PopoverContent>
      </Popover>
      <Button size="icon-xs" variant="ghost" aria-label={`Next ${context} ${selectedPeriod === "custom" ? "period" : selectedPeriod}`} disabled={!navigable} onClick={() => navigate(1)}><ChevronRight className="size-4"/></Button>
    </div>
    {!monthOnly && <div className="col-span-2 inline-flex shrink-0 items-center justify-self-end rounded-lg border border-slate-200 bg-white p-0.5" aria-label={`${context === "history" ? "History" : "Report"} date mode`}>
      {([['week', 'Week'], ['month', 'Month']] as const).map(([value, text]) => <Button key={value} size="sm" variant={period === value ? "default" : "ghost"} aria-pressed={period === value} onClick={() => onPeriodChange(value)}>{text}</Button>)}
    </div>}
  </div>;
}
