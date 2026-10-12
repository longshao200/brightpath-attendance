import ExcelJS from 'exceljs';
import type { RosterClass } from './class-roster-report';
export async function classRosterXlsx(classes:RosterClass[],monthLabel:string) {
  const workbook=new ExcelJS.Workbook();
  workbook.creator='BrightPath';
  const used=new Set<string>();
  for(const row of classes) {
    const stem=(row.name.replace(/[\\/?:*\[\]\x00-\x1f]/g,' ').trim().replace(/^'+|'+$/g,'').trim()||'Class').slice(0,31).replace(/'+$/g,'')||'Class';
    let name=stem, suffix=1;
    while(used.has(name.toLowerCase())){const tail=` (${++suffix})`;name=stem.slice(0,31-tail.length)+tail;}
    used.add(name.toLowerCase());
    const sheet=workbook.addWorksheet(name,{views:[{state:'frozen',ySplit:4}],pageSetup:{paperSize:9,orientation:'portrait',fitToPage:true,fitToWidth:1,fitToHeight:0,showGridLines:false}});
    sheet.getColumn(1).width=65;
    sheet.addRow([row.name]);sheet.addRow([monthLabel]);sheet.addRow(['Current roster']);sheet.addRow(['Student']);
    row.students.forEach(student=>sheet.addRow([String(student.name)]));
    if(!row.students.length)sheet.addRow(['No enrolled students']);
    sheet.eachRow((record,index)=>{
      const displayWidth=Array.from(String(record.getCell(1).value)).reduce((width,character)=>width+(character.codePointAt(0)!>255?2:1),0);
      record.height=index===1?Math.max(36,Math.ceil(displayWidth/43)*22+12):index<=4?24:Math.max(24,Math.ceil(displayWidth/60)*18+12);
      const cell=record.getCell(1);cell.font={name:'Arial',size:index===1?16:11,bold:index===1||index===4};
      cell.alignment={vertical:'middle',wrapText:true};
      if(index>=4)cell.border={top:{style:'thin',color:{argb:'FFD1D5DB'}},bottom:{style:'thin',color:{argb:'FFD1D5DB'}},left:{style:'thin',color:{argb:'FFD1D5DB'}},right:{style:'thin',color:{argb:'FFD1D5DB'}}};
      if(index===4)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE2E8F0'}};
    });
    sheet.pageSetup.printArea=`A1:A${sheet.rowCount}`;sheet.pageSetup.printTitlesRow='1:4';
    sheet.pageSetup.margins={left:0.5,right:0.5,top:0.5,bottom:0.5,header:0.2,footer:0.2};
  }
  if(!classes.length)workbook.addWorksheet('Classes').addRows([['Class Student List'],[monthLabel],['Current roster'],['Student'],['No active Classes']]);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
