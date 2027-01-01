"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ReportDateFilter } from "@/components/report-date-filter";
import { reportMonthWindow } from "@/lib/report-month.mjs";
import { formatMalaysiaDate } from "@/lib/malaysia-date-time";

export function AttendanceHistoryControls({ search, classId, classes, today, week, month, start, end, formatRange, onSearchChange, onClassChange, onMonthChange, onRangeChange }: {
  search: string; classId: string | null; classes: Record<string, unknown>[];
  today: string; week: { start: string; end: string }; month: string; start: string; end: string;
  formatRange: (start: string, end: string) => string;
  onSearchChange: (value: string) => void; onClassChange: (value: string | null) => void;
  onMonthChange: (value: string) => void; onRangeChange: (start: string, end: string) => void;
}) {
  const window = reportMonthWindow(month);
  const isMonth = start === window?.start && end === window?.end;
  const isWeek = start === week.start && end === week.end;
  const [mode, setMode] = useState<"month" | "week" | "custom">(isMonth ? "month" : isWeek ? "week" : "custom");
  const period = mode === "month" && !isMonth || mode === "week" && (!start || !end || new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime() !== 6 * 86400000) ? "custom" : mode;
  const label = isMonth ? window?.label ?? month : start && end ? start === end ? formatMalaysiaDate(start) : formatRange(start, end)
    : start ? `From ${formatMalaysiaDate(start)}` : end ? `Until ${formatMalaysiaDate(end)}` : "All Dates";
  function chooseMonth(value: string) {
    const selected = reportMonthWindow(value);
    if (!selected) return;
    onMonthChange(value); onRangeChange(selected.start, selected.end); setMode("month");
  }
  return <div className="flex flex-wrap items-center gap-2">
    <div className="relative w-full sm:w-auto"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"/>
      <Input aria-label="History search" className="min-h-11 w-full pl-9 sm:w-52" value={search} onChange={(event) => onSearchChange(event.target.value)} placeholder="Search"/>
    </div>
    <Select value={classId ?? "all"} onValueChange={(value) => onClassChange(value === "all" ? null : value)}>
      <SelectTrigger aria-label="Class filter" className="min-h-11 w-full sm:w-52"><SelectValue/></SelectTrigger>
      <SelectContent><SelectItem value="all">All Classes</SelectItem>{classes.map((row) => <SelectItem key={String(row.id)} value={String(row.id)}>{String(row.name)}</SelectItem>)}</SelectContent>
    </Select>
    <div className="w-full min-w-0 sm:w-auto"><ReportDateFilter compact context="history" monthOnly={false} today={today} label={label} period={period} month={month} start={start} end={end}
      onMonthChange={chooseMonth} onRangeChange={(from,to)=>onRangeChange(from,to)} onStartChange={(value) => { onRangeChange(value, end); setMode("custom"); }} onEndChange={(value) => { onRangeChange(start, value); setMode("custom"); }}
      onPeriodChange={(value) => { if (value === "month") chooseMonth(month); else { setMode(value); if (value === "week") onRangeChange(week.start, week.end); } }}
      onQuickDateChange={(choice) => { if (choice === "month") chooseMonth(today.slice(0, 7)); else { onRangeChange(choice === "today" ? today : week.start, choice === "today" ? today : week.end); setMode(choice === "today" ? "custom" : "week"); } }}
      onClearDates={() => { onRangeChange("", ""); setMode("custom"); }}/></div>
  </div>;
}
