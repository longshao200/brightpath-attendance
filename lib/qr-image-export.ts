import QRCode from 'qrcode';
import {zipSync} from 'fflate';
export type QrImageLesson={id:string;className:string;lessonDate:string;startTime:string;endTime:string;type:string;validityMinutes:number;url:string};
export function safeQrName(value:string){return value.normalize('NFKC').replace(/[^\p{L}\p{N}-]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,90)||'Class';}
export function qrImageLabels(row:QrImageLesson){
  if(!Number.isFinite(row.validityMinutes)||row.validityMinutes<0)throw new Error("QR validity is unavailable. Refresh and download again.");
  const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'long',year:'numeric'}).format(new Date(`${row.lessonDate}T12:00:00+08:00`));
  const time=(value:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kuala_Lumpur',hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(`${row.lessonDate}T${value.slice(0,5)}:00+08:00`));
  return {date,time:`${time(row.startTime)} – ${time(row.endTime)}`,type:row.type[0]+row.type.slice(1).toLowerCase(),validity:row.validityMinutes===0?null:`QR validity: ${row.validityMinutes} minutes from first successful check-in`};
}
export function qrImageFilenames(rows:QrImageLesson[]){
  const counts=new Map<string,number>();
  return rows.map(row=>{const base=`${row.lessonDate}_${row.startTime.slice(0,5).replace(':','')}-${row.endTime.slice(0,5).replace(':','')}_${safeQrName(row.className)}`;const n=(counts.get(base)??0)+1;counts.set(base,n);return `${base}${n>1?`_${n}`:''}.png`;});
}
export async function renderQrPng(row:QrImageLesson):Promise<Uint8Array>{
  const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1500;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('Image export is unavailable in this browser.');
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,1200,1500);ctx.fillStyle='#0f172a';ctx.textAlign='center';
  // Wrap long class names instead of clipping or placing important labels only
  // in a filename. Font size shrinks for unusually long names.
  let size=60;ctx.font=`600 ${size}px sans-serif`;
  while(ctx.measureText(row.className).width>1080&&size>24){size-=2;ctx.font=`600 ${size}px sans-serif`;}
  const words=Array.from(row.className);const lines=[''];
  for(const char of words){const i=lines.length-1;if(ctx.measureText(lines[i]+char).width>1080)lines.push(char);else lines[i]+=char;}
  const visible=lines;canvas.height=1500+60*Math.max(0,visible.length-1);
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#0f172a';ctx.textAlign='center';ctx.font=`600 ${size}px sans-serif`;
  visible.forEach((line,i)=>ctx.fillText(line,600,95+i*60));
  const labels=qrImageLabels(row);const top=110+visible.length*60;
  ctx.font='40px sans-serif';ctx.fillText(labels.date,600,top+25);ctx.fillText(labels.time,600,top+85);
  const qr=document.createElement('canvas');await QRCode.toCanvas(qr,row.url,{width:960,margin:4,errorCorrectionLevel:'M',color:{dark:'#000000',light:'#ffffff'}});
  ctx.drawImage(qr,120,top+120,960,960);
  ctx.font='600 34px sans-serif';ctx.fillText(labels.type,600,top+1135);
  if(labels.validity){
    ctx.font='600 32px sans-serif';ctx.fillText(labels.validity,600,top+1195);
    ctx.font='26px sans-serif';ctx.fillText('Lesson window and current server settings apply.',600,top+1245);
  }
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Unable to create PNG.')),'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
export async function buildQrDownload(rows:QrImageLesson[]){
  if(!rows.length||rows.length>200)throw new Error('Select between 1 and 200 lessons.');
  const names=qrImageFilenames(rows);const files:Record<string,Uint8Array>={};
  // Sequential rendering bounds memory for large classes on phones.
  for(let i=0;i<rows.length;i++)files[names[i]]=await renderQrPng(rows[i]);
  return rows.length===1?{bytes:files[names[0]],type:'image/png',filename:names[0]}:{bytes:zipSync(files,{level:0}),type:'application/zip',filename:`${safeQrName(rows[0].className)}_Selected-QR.zip`};
}
