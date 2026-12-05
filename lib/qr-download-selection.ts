export type QrDownloadOccurrence = {id:string;lesson_date:string;start_time:string;end_time:string;type:string;teacher_name?:string;status?:string;sessionId?:string;canStart?:boolean;hasPreviousRound?:boolean;qrDeactivated?:boolean};
export const QR_PAGE_SIZE=10;
export function qrSelectionPreset(rows:QrDownloadOccurrence[],preset:'week'|'month',now=new Date()){
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const day=new Date(`${date}T00:00:00Z`);const weekday=(day.getUTCDay()+6)%7;
  const start=new Date(day);start.setUTCDate(day.getUTCDate()-weekday);
  const end=new Date(start);end.setUTCDate(start.getUTCDate()+7);
  return rows.filter(row=>preset==='month'?row.lesson_date.slice(0,7)===date.slice(0,7):row.lesson_date>=start.toISOString().slice(0,10)&&row.lesson_date<end.toISOString().slice(0,10)).map(row=>row.id);
}
