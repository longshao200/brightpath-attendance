import { jsPDF } from "jspdf";

const metricsDocument = new jsPDF({ unit: "pt", format: "a4" });

const TABLE_X = 42;

const BOTTOM_MARGIN = 42;

function safe(value) {
  return String(value ?? "").replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1");
}

function utf16Hex(value) {
  return Array.from(String(value ?? "")).map((character) => character.charCodeAt(0).toString(16).padStart(4, "0")).join("").toUpperCase();
}

function runs(value) {
  return String(value ?? "").replace(/[–—]/g,"-").replace(/·/g," / ").match(/[\x20-\x7E]+|[^\x20-\x7E]+/gu) ?? [""];
}

function textWidth(value, size, bold = false) {
  return runs(value).reduce((total, part) => {
    if (/^[\x20-\x7E]*$/.test(part)) {
      metricsDocument.setFont("helvetica", bold ? "bold" : "normal");
      metricsDocument.setFontSize(size);
      return total + metricsDocument.getTextWidth(part);
    }
    return total + Array.from(part).length * size;
  }, 0);
}

function wrap(value, maxWidth, size = 8, bold = false) {
  if(String(value??"").includes("\n"))return String(value).split(/\r?\n/).flatMap(line=>wrap(line,maxWidth,size,bold));
  const result = [];
  let line = "";
  const push = () => {
    if (line) result.push(line);
    line = "";
  };
  for (const token of String(value ?? "").match(/\s+|[^\s]+/gu) ?? [""]) {
    if (/^\s+$/u.test(token)) {
      if (line && textWidth(line + " ", size, bold) <= maxWidth) line += " ";
      continue;
    }
    if (textWidth(token, size, bold) <= maxWidth && textWidth(line + token, size, bold) <= maxWidth) {
      line += token;
      continue;
    }
    if (line) push();
    for (const character of Array.from(token)) {
      if (line && textWidth(line + character, size, bold) > maxWidth) push();
      line += character;
    }
  }
  push();
  return result.length ? result : [""];
}

function slug(value) {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "all";
}

export function reportSlug(value) {
  return slug(value);
}

export function makeReportPdf(title, meta, sections, options = {}) {
  const PAGE_WIDTH=options.landscape?(options.format==="a3"?1191:842):595;
  const PAGE_HEIGHT=options.landscape?(options.format==="a3"?842:595):842;
  const TABLE_WIDTH=PAGE_WIDTH-84;
  const TOP=PAGE_HEIGHT-36;
  let y = TOP;
  const pages = [[]];
  let current = pages[0];
  const text = (value, x, size = 9, bold = false) => {
    let cursor = x;
    for (const part of runs(value)) {
      const unicode = /[^\x20-\x7E]/u.test(part);
      const font = unicode ? "F3" : bold ? "F2" : "F1";
      current.push(`BT /${font} ${size} Tf 0 Tc 0 Tw 1 0 0 1 ${cursor.toFixed(2)} ${y.toFixed(2)} Tm ${unicode ? `<${utf16Hex(part)}>` : `(${safe(part)})`} Tj ET`);
      cursor += textWidth(part, size, bold);
    }
  };
  const wrappedText = (value, x, maxWidth, size, bold = false) => {
    for (const line of wrap(value, maxWidth, size, bold)) {
      text(line, x, size, bold);
      y -= size + 4;
    }
  };
  const newPage = () => {
    current = [];
    pages.push(current);
    y = TOP;
    text("BrightPath Tuition Centre", 42, 14, true);
    y -= 24;
    if(!options.compactHeader) wrappedText(title,TABLE_X,TABLE_WIDTH,10,true);
    for (const line of meta.filter(line=>!line.includes("Current roster"))) wrappedText(line,TABLE_X,TABLE_WIDTH,8);
  };
  const sectionHeading = (heading) => wrappedText(heading, TABLE_X, TABLE_WIDTH, 11, true);
  const tableHeader = (section) => {
    const padding=options.landscape && section.headers.length>20?4:12;
    const lines=section.headers.map((header,index)=>wrap(header,Math.max(8,section.widths[index]-padding),8,true));
    const height=Math.max(1,...lines.map(value=>value.length))*12+8;
    current.push(`0.92 g ${TABLE_X} ${y-height+14} ${TABLE_WIDTH} ${height} re f 0 g`);
    let x=TABLE_X+(padding===4?2:4);
    lines.forEach((header,index)=>{const saved=y;header.forEach(line=>{text(line,section.calendar&&index>0?x+(section.widths[index]-padding-textWidth(line,8,true))/2:x,8,true);y-=12;});y=saved;x+=section.widths[index];});
    y-=section.calendar?height-8:height+2;
  };
  const continuation = (section) => {
    newPage();
    sectionHeading(`${section.heading} (continued)`);
    tableHeader(section);
  };

  text("BrightPath Tuition Centre", 42, 14, true);
  y -= 25;
  if(!options.compactHeader){
    wrappedText(title, 42, TABLE_WIDTH, 16, true);
    y -= 4;
  }
  for (const line of meta) {
    for (const part of wrap(line, TABLE_WIDTH, 10)) {
      if (y < BOTTOM_MARGIN + 14) newPage();
      text(part, 42, 10);
      y -= 15;
    }
  }
  y -= 8;

  for (const section of sections) {
    const firstLineCount=Math.max(1,...(section.rows[0]??[]).map((cell,index)=>wrap(cell,Math.max(8,section.widths[index]-(options.landscape&&section.headers.length>20?4:12)),8).length));
    const requiredSpace=Math.min(firstLineCount*12+70,PAGE_HEIGHT-(section.calendar?150:100));
    if(!section.newPage && y<BOTTOM_MARGIN+requiredSpace)newPage();
    if (section.newPage && current.length) newPage();
    else if (y < 100) newPage();
    if (y < BOTTOM_MARGIN + 30) newPage();
    sectionHeading(section.heading);
    for (const detail of section.meta ?? []) {
      for (const line of wrap(detail, TABLE_WIDTH, 8)) {
        if (y < BOTTOM_MARGIN + 12) newPage();
        text(line, TABLE_X, 8);
        y -= 12;
      }
    }
    if (section.meta?.length) y -= 4;
    if (y < BOTTOM_MARGIN + 24) newPage();
    tableHeader(section);

    for (const row of section.rows) {
      const padding=options.landscape && section.headers.length>20?4:12;
      const wrapped = row.map((cell, index) => wrap(cell, Math.max(8, section.widths[index] - padding), 8));
      const lineCount = Math.max(...wrapped.map((lines) => lines.length));
      // Move an ordinary row intact to the next page. Only oversized Notes
      // exceeding a full page are explicitly continued in segments.
      if (lineCount*12+8 > y-BOTTOM_MARGIN && lineCount*12+8 < PAGE_HEIGHT-150) continuation(section);
      let offset = 0;
      while (offset < lineCount) {
        let capacity = Math.floor((y - BOTTOM_MARGIN - 8) / 12);
        if (capacity < 1) {
          continuation(section);
          capacity = Math.floor((y - BOTTOM_MARGIN - 8) / 12);
        }
        const count = Math.min(capacity, lineCount - offset);
        const height = count * 12 + 8;
        current.push(`0.8 G ${TABLE_X} ${y - height + 6} ${TABLE_WIDTH} ${height} re S`);
        let borderX=TABLE_X;
        for(const width of section.widths.slice(0,-1)){borderX+=width;current.push(`0.85 G ${borderX.toFixed(2)} ${(y-height+6).toFixed(2)} m ${borderX.toFixed(2)} ${(y+6).toFixed(2)} l S`);}
        let x = TABLE_X + (padding===4?2:4);
        wrapped.forEach((lines, index) => {
          const segment=index===0 && offset>0 && (section.calendar||section.headers[0]==="Date")?lines.slice(0,count):lines.slice(offset,offset+count);
          segment.forEach((line, lineIndex) => {
            const saved = y;
            y -= lineIndex * 12;
            text(line, section.calendar&&index>0?x+(section.widths[index]-padding-textWidth(line,8))/2:x, 8);
            y = saved;
          });
          x += section.widths[index];
        });
        y -= height;
        offset += count;
        if (offset < lineCount) continuation(section);
      }
    }
  }

  const objects = [];
  pages.forEach((page,index)=>{current=page;y=20;text(`Page ${index+1} of ${pages.length}`,TABLE_X,8);});
  const pageIds = pages.map((_, index) => 6 + index * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  // Explicit character-to-Unicode mapping keeps CID Chinese text readable in
  // browser renderers as well as native PDF readers, without changing content.
  const unicodeId=6+pages.length*2;
  const unicodeMap='/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /BrightPathUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  objects[unicodeId]=`<< /Length ${unicodeMap.length} >>\nstream\n${unicodeMap}\nendstream`;
  objects[5] = `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /ToUnicode ${unicodeId} 0 R /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>`;
  pages.forEach((page, index) => {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const stream = page.join("\n");
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 1; index < objects.length; index++) {
    offsets[index] = pdf.length;
    pdf += `${index} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let index = 1; index < objects.length; index++) pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}