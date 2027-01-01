import { toCanvas } from "html-to-image";

export const TIMETABLE_EXPORT_WIDTH = 1800;
export const TIMETABLE_EXPORT_SCALE = 2;

type TimetablePngExport = Readonly<{
  source: HTMLElement;
  weekStart: string;
  onDiagnostic?: (diagnostic: TimetablePngDiagnostic) => void;
}>;

export type TimetablePngStage = "clone" | "toCanvas" | "toBlob" | "save";

export type TimetablePngDiagnostic = Readonly<{
  stage: TimetablePngStage;
  source: Readonly<{ offsetWidth: number; scrollWidth: number; offsetHeight: number; scrollHeight: number; display: string; visibility: string; hidden: boolean; childCount: number }>;
  clone?: Readonly<{ width: number; height: number }>;
  canvas?: Readonly<{ width: number; height: number }>;
  ok: boolean;
  error?: unknown;
}>;

export class TimetablePngExportError extends Error {
  constructor(public readonly stage: TimetablePngStage, public readonly cause: unknown) {
    super(`Timetable PNG export failed during ${stage}.`, { cause });
    this.name = "TimetablePngExportError";
  }
}

function nextPaint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/**
 * Captures the existing desktop timetable DOM rather than laying out lessons a
 * second time. The temporary fixed-width clone makes exports deterministic on
 * desktop and mobile while keeping surrounding application UI out of the PNG.
 */
export async function exportTimetablePng({ source, weekStart, onDiagnostic }: TimetablePngExport) {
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
  const report = (stage: TimetablePngStage, ok: boolean, details: Omit<TimetablePngDiagnostic, "stage" | "source" | "ok"> = {}) => {
    onDiagnostic?.({ stage, source: sourceDiagnostic, ok, ...details });
  };
  const runStage = async <T>(stage: TimetablePngStage, operation: () => T | Promise<T>, details: Omit<TimetablePngDiagnostic, "stage" | "source" | "ok" | "error"> = {}) => {
    try {
      const result = await operation();
      report(stage, true, details);
      return result;
    } catch (error) {
      report(stage, false, { ...details, error });
      throw new TimetablePngExportError(stage, error);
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

  const captureWidth = Math.max(TIMETABLE_EXPORT_WIDTH, source.scrollWidth);
  host.style.width = `${captureWidth}px`;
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
    width: `${captureWidth}px`,
    maxWidth: "none",
    overflow: "visible",
    background: "white",
    visibility: "visible",
  });
  exportNode.querySelectorAll("[data-timetable-today-label]").forEach((element) => element.remove());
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
    [data-timetable-export-clone] [data-timetable-lesson] { overflow: visible !important; }
    [data-timetable-export-clone] [data-timetable-lesson] strong,
    [data-timetable-export-clone] [data-timetable-lesson] span {
      max-width: 100% !important;
      white-space: normal !important; overflow: visible !important;
      text-overflow: clip !important; overflow-wrap: anywhere !important;
    }
  `;
  host.append(printStyles, exportNode);
  document.body.appendChild(host);

  try {
    await document.fonts?.ready;
    await nextPaint();
    // Expand lanes for wrapped text in the clone only; keep occurrence geometry.
    for (const row of exportNode.querySelectorAll<HTMLElement>("[data-timetable-day-row]")) {
      const cards = [...row.querySelectorAll<HTMLElement>("[data-timetable-lesson]")];
      cards.forEach((card) => { card.style.height = "auto"; });
      const laneHeight = Math.max(84, ...cards.map((card) => Math.ceil(Math.max(card.scrollHeight, card.getBoundingClientRect().height)) + 12));
      cards.forEach((card) => { card.style.top = `${Number(card.dataset.lane) * laneHeight + 1}px`; card.style.height = `${laneHeight - 2}px`; });
      [...row.children].forEach((child) => { (child as HTMLElement).style.height = `${Math.max(86, Number(row.dataset.lanes) * laneHeight)}px`; });
      row.dataset.exportLaneHeight = String(laneHeight);
    }
    // An auto margin is copied into the image as an exact pixel width that fills its row, so a
    // sub-pixel rounding difference can wrap the next badge on top of the lesson name. Leave slack.
    const spacers = [...exportNode.querySelectorAll<HTMLElement>(".mr-auto")].map((element) => ({ element, used: parseFloat(getComputedStyle(element).marginRight) || 0 }));
    spacers.forEach(({ element, used }) => { element.style.marginRight = `${Math.max(0, Math.floor(used) - 2)}px`; });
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
      width: captureWidth,
    }), { clone });
    const canvasDiagnostic = { width: canvas.width, height: canvas.height };
    if (canvas.width <= 0 || canvas.height <= 0) {
      const error = new Error("The timetable canvas has invalid dimensions.");
      report("toCanvas", false, { clone, canvas: canvasDiagnostic, error });
      throw new TimetablePngExportError("toCanvas", error);
    }

    // Keep the captured grid at its full resolution: no paper sizing or page slices.
    const image = document.createElement("canvas");
    const scale = canvas.width / captureWidth;
    const margin = Math.round(20 * scale);
    const headerHeight = Math.round(76 * scale);
    image.width = canvas.width + margin * 2;
    image.height = canvas.height + headerHeight + margin * 2;
    try {
      await runStage("toCanvas", () => {
        const context = image.getContext("2d");
        if (!context) throw new Error("Timetable image canvas unavailable.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, image.width, image.height);
        context.fillStyle = "#0f172a";
        context.font = `bold ${20 * scale}px Arial, sans-serif`;
        context.fillText("BrightPath Tuition Centre", margin, margin + 22 * scale);
        context.font = `bold ${30 * scale}px Arial, sans-serif`;
        context.fillText("Weekly Timetable", margin, margin + 58 * scale);
        context.drawImage(canvas, margin, margin + headerHeight);
      }, { clone, canvas: canvasDiagnostic });
      const blob = await runStage("toBlob", () => new Promise<Blob>((resolve, reject) => {
        image.toBlob((blob) => {
          if (!blob || blob.type !== "image/png" || !blob.size) reject(new Error("The timetable PNG could not be encoded."));
          else resolve(blob);
        }, "image/png");
      }), { clone, canvas: canvasDiagnostic });
      await runStage("save", () => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        try {
          link.href = url;
          link.download = `brightpath-timetable-${weekStart}.png`;
          document.body.appendChild(link);
          link.click();
        } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      }, { clone, canvas: canvasDiagnostic });
    } finally {
      image.width = 0; image.height = 0;
      canvas.width = 0; canvas.height = 0;
    }
  } finally {
    host.remove();
  }
}
