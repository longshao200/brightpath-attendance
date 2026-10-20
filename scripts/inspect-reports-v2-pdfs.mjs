// Parse every generated page and rasterize first/continuation/final pages using
// PDF.js; this checks the PDF bytes, independently of frontend table CSS.
import {readFile,writeFile,readdir,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
const root=new URL('../',import.meta.url).pathname,out=process.env.QA_OUTPUT_DIR??`${root}work/reports-v2-evidence`;
await mkdir(`${out}/rendered`,{recursive:true});const checks=[];
for(const file of (await readdir(out)).filter(f=>f.endsWith('.pdf'))){
 const bytes=new Uint8Array(await readFile(`${out}/${file}`)),task=getDocument({data:bytes,cMapUrl:`${root}public/pdf-cmaps/`,cMapPacked:true,standardFontDataUrl:`${root}node_modules/pdfjs-dist/standard_fonts/`,useSystemFonts:true});
 try{const pdf=await task.promise,texts=[];let calendarMarks=0;
  for(let n=1;n<=pdf.numPages;n++){
   const page=await pdf.getPage(n),viewport=page.getViewport({scale:1}),text=await page.getTextContent();
   assert.ok((viewport.width===595&&viewport.height===842)||(viewport.width===842&&viewport.height===595));
   for(const item of text.items.filter(i=>i.str?.trim())){const [,,,,x,y]=item.transform;assert.ok(x>=41&&x+item.width<=viewport.width-40&&y>=19&&y<=viewport.height-34,`${file} page ${n} out of bounds: ${item.str} (${x},${y},${item.width})`);}
   if(file.includes('Class-Attendance'))calendarMarks+=text.items.filter(i=>Math.abs(i.transform[4]-234)<0.1).reduce((sum,i)=>sum+(i.str.match(/[PA]/g)??[]).length,0);
   if(file.includes('Class-Attendance')&&n===1){
    const ten=text.items.find(i=>i.str==='10'),last=text.items.find(i=>i.str==='31');
    assert.ok(ten&&last,`${file}: calendar dates must remain intact`);assert.equal(ten.transform[5],last.transform[5]);
   }
   const words=text.items.map(i=>i.str??'').join(' ');assert.match(words,new RegExp(`Page ${n} of ${pdf.numPages}`));texts.push(words);
   if(n===1||n===2||n===pdf.numPages){execFileSync('pdftoppm',['-f',String(n),'-singlefile','-scale-to','1500','-png',`${out}/${file}`,`${out}/rendered/${file.replace('.pdf','')}-page-${n}`],{stdio:'pipe',env:{...process.env,XDG_CACHE_HOME:'/tmp/brightpath-pdf-font-cache'}});}
  }
  if(file.includes('student-list')||file.includes('class-list'))assert.match(texts.join(' '),/陈|学生|英文/);
  if(file==='searched-student-list.pdf'){assert.equal(texts.join('').replace(/\s/g,'').match(/陈同名Alex/g)?.length,4);assert.doesNotMatch(texts.join(' '),/学生姓名用于/);}
  if(file.includes('Teacher-Attendance')){const text=texts.join(' ');assert.doesNotMatch(text,/Lesson \/ reference|qa-fixed-report|T00:00:00/);if(file.endsWith('Teacher-Attendance.pdf'))assert.doesNotMatch(text,/\bCancelled\b|\bUnrecorded\b/);if(file.endsWith('Teacher-Attendance-All.pdf')){assert.match(text,/Cancelled/);assert.match(text,/Unrecorded/);assert.match(text,/Original/);}}
  if(file.includes('Class-Attendance'))assert.doesNotMatch(texts.join(' '),/Algebra revision|7:45 PM/);
  if(file.includes('Class-Attendance'))assert.equal(calendarMarks,71*23*2,`${file}: all same-day attendance records must survive PDF pagination`);
  checks.push({file,...(file.includes('Class-Attendance')?{calendarMarks}:{}),pages:pdf.numPages,a4:true,allTextWithinMargins:true,pageNumbers:true,renderedPages:[...new Set([1,Math.min(2,pdf.numPages),pdf.numPages])]});
 }finally{await task.destroy();}
}
await writeFile(`${out}/pdf-checks.json`,JSON.stringify(checks,null,2));console.log(JSON.stringify(checks,null,2));
