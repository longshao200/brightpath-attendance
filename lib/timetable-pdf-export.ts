import { toCanvas } from "html-to-image";
import { jsPDF } from "jspdf";

export const TIMETABLE_EXPORT_WIDTH = 1800;
export const TIMETABLE_EXPORT_SCALE = 2;

type TimetablePdfExport = Readonly<{
  source: HTMLElement;
  teacherName: string;
  platformLabel: string;
  weekLabel: string;
  weekStart: string;
  onDiagnostic?: (diagnostic: TimetablePdfDiagnostic) => void;
}>;

export type TimetablePdfStage = "clone" | "toCanvas" | "toDataURL" | "addImage" | "save";

export type TimetablePdfDiagnostic = Readonly<{
  stage: TimetablePdfStage;
  source: Readonly<{ offsetWidth: number; scrollWidth: number; offsetHeight: number; scrollHeight: number; display: string; visibility: string; hidden: boolean; childCount: number }>;
  clone?: Readonly<{ width: number; height: number }>;
  canvas?: Readonly<{ width: number; height: number }>;
  ok: boolean;
  error?: unknown;
}>;

export class TimetablePdfExportError extends Error {
  constructor(public readonly stage: TimetablePdfStage, public readonly cause: unknown) {
    super(`Timetable PDF export failed during ${stage}.`, { cause });
    this.name = "TimetablePdfExportError";
  }
}

function nextPaint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/**
 * Captures the existing desktop timetable DOM rather than laying out lessons a
 * second time. The temporary fixed-width clone makes exports deterministic on
 * desktop and mobile while keeping surrounding application UI out of the PDF.
 */
export async function exportTimetablePdf({ source, teacherName, platformLabel, weekLabel, weekStart, onDiagnostic }: TimetablePdfExport) {
  const sourceStyle = getComputedStyle(source);
  const sourceDiagnostic = {
    offsetWidth: source.offsetWidth,
    scrollWidth: source.scrollWidth,
    offsetHeight: source.offsetHeight,
    scrollHeight: source.scrollHeight,
    display: sourceStyle.display,
    visibility: sourceStyle.visibility,
    hidden: source.classList.contains("hidden"),
    childCount: source.childElementCount,
  };
  const report = (stage: TimetablePdfStage, ok: boolean, details: Omit<TimetablePdfDiagnostic, "stage" | "source" | "ok"> = {}) => {
    onDiagnostic?.({ stage, source: sourceDiagnostic, ok, ...details });
  };
  const runStage = async <T>(stage: TimetablePdfStage, operation: () => T | Promise<T>, details: Omit<TimetablePdfDiagnostic, "stage" | "source" | "ok" | "error"> = {}) => {
    try {
      const result = await operation();
      report(stage, true, details);
      return result;
    } catch (error) {
      report(stage, false, { ...details, error });
      throw new TimetablePdfExportError(stage, error);
    }
  };
  const host = document.createElement("div");
  host.dataset.timetableExportHost = "true";
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${TIMETABLE_EXPORT_WIDTH}px`,
    background: "white",
    display: "block",
    pointerEvents: "none",
    visibility: "visible",
    zIndex: "-1",
  });

  const exportNode = source.cloneNode(true) as HTMLElement;
  exportNode.dataset.timetableExportClone = "true";
  exportNode.classList.remove("hidden", "overflow-x-auto", "md:block");
  exportNode.querySelectorAll<HTMLElement>("[data-browser-date-focus]").forEach((element) => {
    const selectedDayBody = element.hasAttribute("data-selected-day-body");
    element.removeAttribute("data-browser-date-focus");
    element.removeAttribute("data-selected-day-header");
    element.removeAttribute("data-selected-day-body");
    element.removeAttribute("aria-current");
    element.classList.remove("browser-selected-date", "bg-sky-50", "bg-sky-50/40", "bg-sky-100", "border-sky-300", "border-y", "border-l", "border-y-sky-200", "border-l-sky-200", "border-r-sky-200", "ring-1", "ring-inset", "ring-sky-300", "ring-sky-200");
    if (selectedDayBody) element.classList.remove("border-r");
  });
  Object.assign(exportNode.style, {
    display: "block",
    height: "auto",
    width: `${TIMETABLE_EXPORT_WIDTH}px`,
    maxWidth: "none",
    overflow: "visible",
    background: "white",
    visibility: "visible",
  });
  exportNode.scrollTop = 0;
  exportNode.scrollLeft = 0;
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
    [data-timetable-export-clone] [data-timetable-time-header],
    [data-timetable-export-clone] [data-timetable-day-axis],
    [data-timetable-export-clone] [data-timetable-corner] {
      position: relative !important;
      left: auto !important;
      top: auto !important;
    }
    [data-timetable-export-clone] [title] { pointer-events: none !important; }
  `;
  host.append(printStyles, exportNode);
  document.body.appendChild(host);

  try {
    await document.fonts?.ready;
    await nextPaint();
    const cloneRect = exportNode.getBoundingClientRect();
    const clone = { width: Math.ceil(cloneRect.width), height: Math.ceil(Math.max(cloneRect.height, exportNode.scrollHeight)) };
    await runStage("clone", () => {
      if (clone.width <= 0 || clone.height <= 0) throw new Error("The timetable export clone has invalid dimensions.");
    }, { clone });
    const canvas = await runStage("toCanvas", () => toCanvas(exportNode, {
      backgroundColor: "#ffffff",
      cacheBust: true,
      height: clone.height,
      pixelRatio: TIMETABLE_EXPORT_SCALE,
      width: TIMETABLE_EXPORT_WIDTH,
    }), { clone });
    const canvasDiagnostic = { width: canvas.width, height: canvas.height };
    if (canvas.width <= 0 || canvas.height <= 0) {
      const error = new Error("The timetable canvas has invalid dimensions.");
      report("toCanvas", false, { clone, canvas: canvasDiagnostic, error });
      throw new TimetablePdfExportError("toCanvas", error);
    }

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
    pdf.text(`Teacher: ${teacherName}  |  Platform: ${platformLabel}`, margin, 26);
    pdf.text(`Week: ${weekLabel}`, pageWidth / 2, 26, { align: "center" });
    const image = await runStage("toDataURL", () => canvas.toDataURL("image/jpeg", 0.96), { clone, canvas: canvasDiagnostic });
    await runStage("addImage", () => pdf.addImage(image, "JPEG", margin + (availableWidth - imageWidth) / 2, imageTop, imageWidth, imageHeight, undefined, "FAST"), { clone, canvas: canvasDiagnostic });
    await runStage("save", () => pdf.save(`brightpath-timetable-${weekStart}.pdf`), { clone, canvas: canvasDiagnostic });
  } finally {
    host.remove();
  }
}
