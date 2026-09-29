import { toCanvas } from "html-to-image";
import { jsPDF } from "jspdf";

export const TIMETABLE_EXPORT_WIDTH = 1400;
export const TIMETABLE_EXPORT_SCALE = 2;

type TimetablePdfExport = Readonly<{
  source: HTMLElement;
  teacherName: string;
  weekLabel: string;
  weekStart: string;
}>;

function nextPaint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/**
 * Captures the existing desktop timetable DOM rather than laying out lessons a
 * second time. The temporary fixed-width clone makes exports deterministic on
 * desktop and mobile while keeping surrounding application UI out of the PDF.
 */
export async function exportTimetablePdf({ source, teacherName, weekLabel, weekStart }: TimetablePdfExport) {
  const host = document.createElement("div");
  host.dataset.timetableExportHost = "true";
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${TIMETABLE_EXPORT_WIDTH}px`,
    background: "white",
    pointerEvents: "none",
    zIndex: "-1",
  });

  const exportNode = source.cloneNode(true) as HTMLElement;
  exportNode.dataset.timetableExportClone = "true";
  exportNode.classList.remove("hidden", "overflow-x-auto", "md:block");
  Object.assign(exportNode.style, {
    display: "block",
    width: `${TIMETABLE_EXPORT_WIDTH}px`,
    maxWidth: "none",
    overflow: "visible",
    background: "white",
  });
  exportNode.querySelectorAll<HTMLElement>("button, [tabindex]").forEach((element) => {
    element.tabIndex = -1;
    element.style.pointerEvents = "none";
  });

  const printStyles = document.createElement("style");
  printStyles.textContent = `
    [data-timetable-export-clone], [data-timetable-export-clone] * {
      animation: none !important;
      caret-color: transparent !important;
      cursor: default !important;
      outline: none !important;
      scroll-behavior: auto !important;
      transition: none !important;
      user-select: none !important;
    }
    [data-timetable-export-clone] { border-color: rgb(148 163 184) !important; }
    [data-timetable-export-clone] [title] { pointer-events: none !important; }
  `;
  host.append(printStyles, exportNode);
  document.body.appendChild(host);

  try {
    await document.fonts?.ready;
    await nextPaint();
    const height = Math.ceil(exportNode.scrollHeight);
    const canvas = await toCanvas(exportNode, {
      backgroundColor: "#ffffff",
      cacheBust: true,
      height,
      pixelRatio: TIMETABLE_EXPORT_SCALE,
      width: TIMETABLE_EXPORT_WIDTH,
    });

    const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const imageTop = 35;
    const availableWidth = pageWidth - margin * 2;
    const availableHeight = pageHeight - imageTop - margin;
    const scale = Math.min(availableWidth / canvas.width, availableHeight / canvas.height);
    const imageWidth = canvas.width * scale;
    const imageHeight = canvas.height * scale;

    pdf.setTextColor(15, 23, 42);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    pdf.text("BrightPath Tuition Centre", margin, 10);
    pdf.setFontSize(16);
    pdf.text("Weekly Timetable", margin, 18);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.text(`Teacher: ${teacherName}`, margin, 26);
    pdf.text(`Week: ${weekLabel}`, pageWidth / 2, 26, { align: "center" });
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.96), "JPEG", margin + (availableWidth - imageWidth) / 2, imageTop, imageWidth, imageHeight, undefined, "FAST");
    pdf.save(`brightpath-timetable-${weekStart}.pdf`);
  } finally {
    host.remove();
  }
}
