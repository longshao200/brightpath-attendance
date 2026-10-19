export type MonthlyGroup = {id:string;name:string;days:string[];dates:string[];rows:{id:string;name:string;cells:{value:string;detail:string;marks:{number:number;status:string}[]}[]}[];lessonTimes:{date:string;number:number;className:string;time:string}[];notes:{date:string;note:string}[];times:string};
export function effectiveAttendance(rows:Record<string,unknown>[],start:string,end:string,today:string):Record<string,unknown>[];
export function monthlyAttendance(rows:Record<string,unknown>[],kind:string,month:string,today:string,entities?:{id:string;name:string}[],lessons?:Record<string,unknown>[]):MonthlyGroup[];
export function monthlyPdfSections(groups:MonthlyGroup[],kind:string):{heading:string;headers:string[];widths:number[];rows:string[][];newPage?:boolean;meta?:string[]}[];

export function attendanceDateGrid(rows:Record<string,unknown>[],kind:string,start:string,end:string,today:string,entities?:{id:string;name:string}[],lessons?:Record<string,unknown>[],weekly?:boolean):MonthlyGroup[];
export function reportNameMatches(name:unknown,query:unknown):boolean;
export function reportRangeLabel(start:string,end:string):string;
export function attendanceReportType(type:unknown):unknown;
export function attendanceReportLabel(type:unknown):string;
export function effectiveAttendanceLesson(row:Record<string,unknown>):boolean;
