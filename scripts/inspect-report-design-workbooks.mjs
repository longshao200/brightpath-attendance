import ExcelJS from 'exceljs';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out=process.env.QA_OUTPUT_DIR??fileURLToPath(new URL('../work/report-design/evidence',import.meta.url));
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const ctx=await browser.newContext({viewport:{width:900,height:1000}});await ctx.route('**/*',route=>route.abort());
const summary=[],escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
try{
for(const name of ['all-class-student-list.xlsx','single-class-student-list.xlsx']){
 const book=new ExcelJS.Workbook();await book.xlsx.load(await readFile(`${out}/${name}`));const used=new Set();
 for(let index=0;index<book.worksheets.length;index++){
  const sheet=book.worksheets[index];assert.ok(sheet.name.length<=31&&!/[\\/?:*\[\]]/.test(sheet.name));assert.ok(!used.has(sheet.name.toLowerCase()));used.add(sheet.name.toLowerCase());
  assert.equal(sheet.views[0].ySplit,2);assert.equal(sheet.pageSetup.printTitlesRow,'1:2');assert.equal(sheet.pageSetup.printArea,`A1:A${sheet.rowCount}`);assert.equal(sheet.getColumn(1).width,65);assert.equal(sheet.getCell('A2').value,'Student');
  const data=[];sheet.eachRow((row,i)=>{const cell=row.getCell(1);assert.equal(cell.type,ExcelJS.ValueType.String);assert.equal(cell.alignment.wrapText,true);assert.equal(cell.font.name,'Arial');assert.ok(row.height>=24);if(i>=2)assert.equal(cell.border.bottom.style,'thin');data.push({row:i,value:cell.value,height:row.height});});
  assert.ok(!data.some(row=>String(row.value).includes('Current roster')));assert.ok(!data.some(row=>row.value==='QA Student 6'));
  const filename=`${name.replace('.xlsx','')}-sheet-${index+1}.png`;const page=await ctx.newPage();
  await page.setContent(`<html><body style="font-family:Arial,sans-serif;background:#f1f5f9;padding:25px"><h2>Opened XLSX · ${escape(sheet.name)}</h2><p>ExcelJS worksheet/style inspection; not native Excel UI</p><table style="border-collapse:collapse;width:560px;background:white;table-layout:fixed">${data.map(row=>`<tr><td style="border:${row.row>=2?'1px solid #d1d5db':'none'};padding:6px 8px;overflow-wrap:anywhere;white-space:pre-wrap;height:${row.height*1.33}px;font-size:${row.row===1?16:11}pt;font-weight:${row.row<=2?'bold':'normal'};background:${row.row===2?'#e2e8f0':'white'}">${escape(row.value)}</td></tr>`).join('')}</table></body></html>`);await page.screenshot({path:`${out}/${filename}`,fullPage:true});await page.close();
  summary.push({file:name,sheet:sheet.name,className:sheet.getCell('A1').value,rows:sheet.rowCount,students:sheet.getCell('A3').value==='No enrolled students'?0:Math.max(0,sheet.rowCount-2),freeze:sheet.views[0].ySplit,width:sheet.getColumn(1).width,printArea:sheet.pageSetup.printArea,printTitlesRow:sheet.pageSetup.printTitlesRow,allNamesText:true,allRowsWrapped:true,screenshot:filename});
 }
}
await writeFile(`${out}/excel-inspection.json`,JSON.stringify({method:'ExcelJS opened actual exported OOXML; metadata checked and loaded cell/style preview rendered by Chromium. Native Excel/LibreOffice not run.',sheets:summary},null,2));console.log(JSON.stringify(summary));
}finally{await browser.close();}
