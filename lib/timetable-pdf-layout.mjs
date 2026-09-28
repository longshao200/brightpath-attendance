/** A4-landscape geometry shared by the pure layout pass and the PDF renderer. */
export const PDF_GRID = Object.freeze({
  pageWidth: 842, pageHeight: 595, margin: 20, dayColumnWidth: 62,
  gridTop: 476, gridBottom: 26, timeHeaderHeight: 38,
  emptyRowHeight: 25, laneHeight: 44, rowPadding: 3, cardGap: 2,
});
export const PDF_LAYOUT = PDF_GRID;
const DAY_NAMES = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const TONES = ["0.89 0.95 0.98", "0.89 0.97 0.95", "0.94 0.92 0.98", "1 0.95 0.84", "0.92 0.93 0.99", "0.90 0.97 0.92"];
const timeMinutes = (value) => { const [hour, minute] = String(value).slice(0,5).split(":").map(Number); return hour * 60 + minute; };
const addDays = (date, amount) => { const value=new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate()+amount); return value.toISOString().slice(0,10); };
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
const clock = (minute) => { const normalized=minute%(24*60), hour=Math.floor(normalized/60); return `${hour%12||12}:${String(normalized%60).padStart(2,"0")} ${hour<12?"AM":"PM"}`; };
const colorIndex = (id) => { let hash=0; for(const character of String(id)) hash=(hash*31+character.charCodeAt(0))>>>0; return hash%TONES.length; };
const truncate = (value, limit) => {
  const characters = Array.from(String(value ?? ""));
  return characters.length <= limit ? characters.join("") : `${characters.slice(0, Math.max(1, limit - 1)).join("")}…`;
};

const compactClock = (minute) => {
  const normalized = minute % (24 * 60);
  const hour = Math.floor(normalized / 60);
  return `${hour % 12 || 12}:${String(normalized % 60).padStart(2, "0")}`;
};

const lessonTimeLabel = (startTime, endTime) => {
  const start = timeMinutes(startTime);
  const end = timeMinutes(endTime);
  const endHour = Math.floor((end % (24 * 60)) / 60);
  return `${compactClock(start)}–${compactClock(end)} ${endHour < 12 ? "AM" : "PM"}`;
};

export function authoritativeSubject(value) {
  const subject=typeof value === "string" ? value.trim() : "";
  return subject && !["undefined","null","unknown","??"].includes(subject.toLowerCase()) ? subject : "Subject not set";
}

export function pdfVisibleRange(lessons) {
  if(!lessons.length) return {start:8*60,end:18*60};
  const earliest=Math.min(...lessons.map((lesson)=>timeMinutes(lesson.startTime)));
  const latest=Math.max(...lessons.map((lesson)=>timeMinutes(lesson.endTime)));
  const start=clamp(Math.floor(earliest/60)*60,0,23*60);
  return {start,end:clamp(Math.max(start+60,Math.ceil(latest/60)*60),60,24*60)};
}

/** Deterministic interval partitioning: lanes depend only on true time overlap. */
export function buildPdfDays(lessons, weekStart, rangeStart, rangeEnd, timelineLeft, timelineWidth) {
  const rangeDuration=Math.max(60,rangeEnd-rangeStart);
  return DAY_NAMES.map((name,index)=>{
    const date=addDays(weekStart,index);
    const rows=lessons.filter((lesson)=>lesson.date===date).sort((a,b)=>timeMinutes(a.startTime)-timeMinutes(b.startTime)||timeMinutes(a.endTime)-timeMinutes(b.endTime)||String(a.key).localeCompare(String(b.key)));
    const laneEnds=[];
    const blocks=rows.map((lesson)=>{
      const start=clamp(timeMinutes(lesson.startTime),rangeStart,rangeEnd);
      const end=clamp(timeMinutes(lesson.endTime),start,rangeEnd);
      let lane=laneEnds.findIndex((laneEnd)=>laneEnd<=start);
      if(lane<0) lane=laneEnds.length;
      laneEnds[lane]=end;
      const x=timelineLeft+((start-rangeStart)/rangeDuration)*timelineWidth;
      const right=timelineLeft+((end-rangeStart)/rangeDuration)*timelineWidth;
      return {...lesson,subject:authoritativeSubject(lesson.subject),lane,x,width:Math.max(0,right-x)};
    });
    const laneCount=Math.max(1,laneEnds.length);
    const height=blocks.length ? laneCount*PDF_GRID.laneHeight+PDF_GRID.rowPadding*2 : PDF_GRID.emptyRowHeight;
    return {index,name,date,laneCount,height,blocks};
  });
}

/** Exhaustively chooses contiguous complete-day pages: fewest pages first, then best height balance. */
export function paginatePdfDays(days, availableHeight=PDF_GRID.gridTop-PDF_GRID.gridBottom) {
  let best=null;
  const visit=(cursor,pages)=>{
    if(cursor===days.length){
      const heights=pages.map((page)=>page.reduce((sum,day)=>sum+Math.min(day.height,availableHeight),0));
      const average=heights.reduce((sum,height)=>sum+height,0)/heights.length;
      const imbalance=heights.reduce((sum,height)=>sum+(height-average)**2,0);
      const singletonPenalty=pages.filter((page)=>page.length===1).length*availableHeight**2;
      const score=pages.length*1e9+singletonPenalty+imbalance;
      if(!best||score<best.score) best={score,pages:pages.map((page)=>[...page])};
      return;
    }
    let used=0;
    for(let end=cursor;end<days.length;end++){
      used+=Math.min(days[end].height,availableHeight);
      if(used>availableHeight) break;
      visit(end+1,[...pages,days.slice(cursor,end+1)]);
    }
  };
  visit(0,[]);
  return best?.pages ?? [days];
}

/** Adds final row/card rectangles. Every card is constructed inside its complete day row. */
export function composePdfGrid(lessons, weekStart) {
  const range=pdfVisibleRange(lessons);
  const timelineLeft=PDF_GRID.margin+PDF_GRID.dayColumnWidth;
  const timelineWidth=PDF_GRID.pageWidth-timelineLeft-PDF_GRID.margin;
  const days=buildPdfDays(lessons,weekStart,range.start,range.end,timelineLeft,timelineWidth);
  const pageGroups=paginatePdfDays(days);
  const pages=pageGroups.map((group)=>{
    let top=PDF_GRID.gridTop;
    const rows=group.map((day)=>{
      const allocatedHeight=Math.min(day.height,PDF_GRID.gridTop-PDF_GRID.gridBottom);
      const laneHeight=day.blocks.length ? (allocatedHeight-PDF_GRID.rowPadding*2)/day.laneCount : 0;
      const bottom=top-allocatedHeight;
      const blocks=day.blocks.map((lesson)=>({
        ...lesson,
        y:bottom+PDF_GRID.rowPadding+(day.laneCount-lesson.lane-1)*laneHeight+PDF_GRID.cardGap/2,
        height:Math.max(1,laneHeight-PDF_GRID.cardGap),
      }));
      const row={...day,top,bottom,height:allocatedHeight,blocks}; top=bottom; return row;
    });
    return {rows,gridBottom:top};
  });
  return {range,timelineLeft,timelineWidth,pages};
}

const pdfHex=(value)=>{const bytes=[];for(const character of String(value??"")){const point=character.codePointAt(0)??32;if(point<=0xffff)bytes.push(point>>8,point&255);else{const adjusted=point-0x10000,high=0xd800+(adjusted>>10),low=0xdc00+(adjusted&1023);bytes.push(high>>8,high&255,low>>8,low&255);}}return bytes.map((byte)=>byte.toString(16).padStart(2,"0")).join("");};
const pdfLiteral=(value)=>String(value??"").replaceAll("\\","\\\\").replaceAll("(","\\(").replaceAll(")","\\)");

export function renderTimetablePdf(teacher,weekStart,weekEnd,lessons) {
  const layout=composePdfGrid(lessons,weekStart);
  const streams=layout.pages.map((page,pageIndex)=>{
    const commands=["0 g 0 G"];
    const text=(value,x,y,size=8,bold=false)=>{
      const content=String(value??"");
      const unicode=/[^\x20-\x7e]/.test(content);
      commands.push(`0 g BT /${unicode?"FC":bold?"F2":"F1"} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm ${unicode?`<${pdfHex(content)}>`:`(${pdfLiteral(content)})`} Tj ET`);
    };
    text("BrightPath Tuition Centre",PDF_GRID.margin,574,10,true); text("Weekly Timetable",PDF_GRID.margin,552,15,true);
    text(`Teacher: ${teacher}`,PDF_GRID.margin,532,9); text(`Week: ${weekStart} - ${weekEnd}`,276,532,9);
    if(layout.pages.length>1) text(`Page ${pageIndex+1} of ${layout.pages.length}`,742,532,8,true);
    commands.push(`0.94 g ${PDF_GRID.margin} ${PDF_GRID.gridTop} ${PDF_GRID.dayColumnWidth} ${PDF_GRID.timeHeaderHeight} re f`);
    text("DAY / TIME",PDF_GRID.margin+6,PDF_GRID.gridTop+14,7,true);
    const minuteWidth=layout.timelineWidth/(layout.range.end-layout.range.start);
    for(let minute=layout.range.start;minute<=layout.range.end;minute+=60){
      const x=layout.timelineLeft+(minute-layout.range.start)*minuteWidth;
      commands.push(`0.55 G ${x.toFixed(2)} ${page.gridBottom.toFixed(2)} m ${x.toFixed(2)} ${(PDF_GRID.gridTop+PDF_GRID.timeHeaderHeight).toFixed(2)} l S`);
      const labelX=clamp(x-14,layout.timelineLeft+3,PDF_GRID.pageWidth-PDF_GRID.margin-34);
      text(clock(minute),labelX,PDF_GRID.gridTop+14,7,true);
      if(minute+30<layout.range.end){const half=x+30*minuteWidth;commands.push(`0.86 G ${half.toFixed(2)} ${page.gridBottom.toFixed(2)} m ${half.toFixed(2)} ${PDF_GRID.gridTop.toFixed(2)} l S`);}
    }
    commands.push(`0.55 G ${PDF_GRID.margin} ${PDF_GRID.gridTop} ${PDF_GRID.pageWidth-PDF_GRID.margin*2} ${PDF_GRID.timeHeaderHeight} re S`);
    for(const row of page.rows){
      commands.push(`0.975 g ${PDF_GRID.margin} ${row.bottom.toFixed(2)} ${PDF_GRID.dayColumnWidth} ${row.height.toFixed(2)} re f 0.55 G ${PDF_GRID.margin} ${row.bottom.toFixed(2)} ${PDF_GRID.pageWidth-PDF_GRID.margin*2} ${row.height.toFixed(2)} re S`);
      text(row.name,PDF_GRID.margin+6,row.top-15,7.5,true); if(row.height>=34) text(row.date.slice(8),PDF_GRID.margin+6,row.top-28,7);
      for(const lesson of row.blocks){
        if(lesson.width<=0) continue;
        const fill=lesson.status==="CANCELLED"?"0.92 0.92 0.92":TONES[colorIndex(lesson.classId)];
        commands.push(`${fill} rg ${lesson.x.toFixed(2)} ${lesson.y.toFixed(2)} ${lesson.width.toFixed(2)} ${lesson.height.toFixed(2)} re f 0.38 G ${lesson.x.toFixed(2)} ${lesson.y.toFixed(2)} ${lesson.width.toFixed(2)} ${lesson.height.toFixed(2)} re S q ${lesson.x.toFixed(2)} ${lesson.y.toFixed(2)} ${lesson.width.toFixed(2)} ${lesson.height.toFixed(2)} re W n 0 g`);
        const chars=Math.max(2,Math.floor((lesson.width-7)/4.7)),pad=3.5;
        const showSubject=lesson.width>=72;
        text(truncate(lesson.className,chars),lesson.x+pad,lesson.y+lesson.height-10,8,true);
        if(showSubject) text(truncate(lesson.subject,chars),lesson.x+pad,lesson.y+lesson.height-20,6.8,true);
        text(truncate(lessonTimeLabel(lesson.startTime,lesson.endTime),chars),lesson.x+pad,lesson.y+(showSubject?6:lesson.height-22),6.1);
        if(lesson.height>=54&&lesson.width>=100) text(truncate(lesson.platform??"Other",Math.floor(chars/2)),lesson.x+pad,lesson.y+4,5.3);
        const type=lesson.status==="CANCELLED"?"CANCELLED":`${lesson.type}${lesson.isSubstitute?" / SUBSTITUTE":""}`;
        if(lesson.height>=54&&lesson.width>=170) text(truncate(type,Math.floor(chars/2)),lesson.x+lesson.width/2,lesson.y+4,4.8,true);
        commands.push("Q");
      }
    }
    return commands.join("\n");
  });
  const cidFont="<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>";
  const cidDescriptor="<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>";
  const cidDescendant="<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 500 >>";
  const objects=["","<< /Type /Catalog /Pages 2 0 R >>","","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",cidDescendant,cidDescriptor,cidFont];
  const pageIds=[];for(const stream of streams){const pageId=objects.length,contentId=pageId+1;pageIds.push(pageId);objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_GRID.pageWidth} ${PDF_GRID.pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /FC 7 0 R >> >> /Contents ${contentId} 0 R >>`);objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);}
  objects[2]=`<< /Type /Pages /Kids [${pageIds.map((id)=>`${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let output="%PDF-1.4\n";const offsets=[0];for(let index=1;index<objects.length;index++){offsets[index]=output.length;output+=`${index} 0 obj\n${objects[index]}\nendobj\n`;}const xref=output.length;output+=`xref\n0 ${objects.length}\n0000000000 65535 f \n`;for(let index=1;index<objects.length;index++)output+=`${String(offsets[index]).padStart(10,"0")} 00000 n \n`;output+=`trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;return new TextEncoder().encode(output);
}
