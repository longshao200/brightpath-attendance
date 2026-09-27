import type { TimetableLesson } from "./timetable";
export const PDF_GRID: Readonly<Record<string,number>>;
export const PDF_LAYOUT: typeof PDF_GRID;
export function authoritativeSubject(value:unknown):string;
export function pdfVisibleRange(lessons:TimetableLesson[]):{start:number;end:number};
export function buildPdfDays(lessons:TimetableLesson[],weekStart:string,rangeStart:number,rangeEnd:number,timelineLeft:number,timelineWidth:number):any[];
export function paginatePdfDays(days:any[],availableHeight?:number):any[][];
export function composePdfGrid(lessons:TimetableLesson[],weekStart:string):any;
export function renderTimetablePdf(teacher:string,weekStart:string,weekEnd:string,lessons:TimetableLesson[]):Uint8Array;
