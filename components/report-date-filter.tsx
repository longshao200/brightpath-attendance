"use client";

import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type ReportPeriod = "week" | "month" | "custom";

export function ReportDateFilter({ monthOnly, today, label, period, month, start, end, onPeriodChange, onMonthChange, onStartChange, onEndChange, context = "report", onClearDates, onQuickDateChange }: {
  context?: "report" | "history";
  onClearDates?: () => void;
  onQuickDateChange?: (choice: "today" | "week" | "month") => void;
  monthOnly: boolean;
  today: string;
  label: string;
  period: ReportPeriod;
  month: string;
  start: string;
  end: string;
  onPeriodChange: (period: ReportPeriod) => void;
  onMonthChange: (month: string) => void;
  onStartChange: (date: string) => void;
  onEndChange: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedPeriod = monthOnly ? "month" : period;
  function thisMonth() {
    if (onQuickDateChange) onQuickDateChange("month");
    else { onMonthChange(today.slice(0, 7)); if (!monthOnly) onPeriodChange("month"); }
    setOpen(false);
  }
  function navigateMonth(offset: number) {
    const [year, number] = month.split("-").map(Number);
    onMonthChange(new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7));
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button size="sm" variant="outline" aria-label={monthOnly ? "Choose schedule month" : `Choose ${context} period`}>
      <CalendarDays className="size-4"/><span className="tabular-nums">{label}</span>
    </Button></PopoverTrigger>
    <PopoverContent align="end" className="w-[min(23rem,calc(100vw-2rem))] p-2">
      <div className="flex gap-3">
        <div className="flex shrink-0 flex-col items-start gap-1 border-r pr-2" aria-label={`Quick ${context} dates`}>
          {!monthOnly && <>
            <Button size="sm" variant="ghost" aria-pressed={period === "custom" && start === today && end === today} onClick={() => { if (onQuickDateChange) onQuickDateChange("today"); else { onStartChange(today); onEndChange(today); onPeriodChange("custom"); } setOpen(false); }}>Today</Button>
            <Button size="sm" variant="ghost" aria-pressed={period === "week"} onClick={() => { if (onQuickDateChange) onQuickDateChange("week"); else onPeriodChange("week"); setOpen(false); }}>This Week</Button>
          </>}
          <Button size="sm" variant="ghost" aria-pressed={selectedPeriod === "month" && month === today.slice(0, 7)} onClick={thisMonth}>This Month</Button>
          {onClearDates && <Button size="sm" variant="ghost" aria-pressed={!start && !end} onClick={() => { onClearDates(); setOpen(false); }}>All Dates</Button>}
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          {!monthOnly && <div className="flex flex-wrap gap-1" aria-label={`${context === "history" ? "History" : "Report"} date mode`}>
            {([['week', 'Week'], ['month', 'Month'], ['custom', 'Custom']] as const).map(([value, text]) => <Button key={value} size="sm" variant={period === value ? "default" : "outline"} aria-pressed={period === value} onClick={() => onPeriodChange(value)}>{text}</Button>)}
          </div>}
          {selectedPeriod === "month" && <div className="flex items-center gap-1">
            <Button size="icon-xs" variant="ghost" aria-label={`Previous ${context} month`} onClick={() => navigateMonth(-1)}><ChevronLeft className="size-4"/></Button>
            <Input aria-label={monthOnly ? "Schedule month" : context === "history" ? "History month" : "Report month"} type="month" value={month} onChange={(event) => { if (event.target.value) onMonthChange(event.target.value); }} className="min-w-0 flex-1 px-2 text-xs md:text-xs"/>
            <Button size="icon-xs" variant="ghost" aria-label={`Next ${context} month`} onClick={() => navigateMonth(1)}><ChevronRight className="size-4"/></Button>
          </div>}
          {selectedPeriod === "week" && <p className="text-sm tabular-nums">{label}</p>}
          {selectedPeriod === "custom" && <div className="space-y-2">
            <label className="block text-xs">From<Input type="date" value={start} onChange={(event) => onStartChange(event.target.value)}/></label>
            <label className="block text-xs">To<Input type="date" value={end} onChange={(event) => onEndChange(event.target.value)}/></label>
          </div>}
        </div>
      </div>
    </PopoverContent>
  </Popover>;
}
