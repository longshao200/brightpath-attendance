import { useEffect, useState } from "react";
import { qrWindow } from "@/lib/lesson-qr-window";

// Attendance presentation only: never change the authoritative lesson window.
export function classDetailAttendanceState(row: Record<string, unknown>, now: number) {
  const state = String(row.attendance_state);
  const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
  if (["CANCELLED", "REPLACED"].includes(occurrenceStatus)) return occurrenceStatus;
  if (["CANCELLED", "REPLACED", "CLOSED", "OPEN"].includes(state)) return state;
  const session = row.session as Record<string, unknown> | undefined;
  if (session?.status === "CLOSED" || session?.status === "OPEN") return String(session.status);
  // An existing session must never be presented as a fresh QR/Manual start.
  if (row.session_id || session) return state;
  const window = qrWindow(row, now);
  if (!Number.isFinite(window.start) || !Number.isFinite(window.cutoff)) return state;
  return now < window.start ? "UPCOMING" : now < window.cutoff ? "AVAILABLE" : "NOT_RECORDED";
}

export function useClassDetailAttendanceClock(rows: Record<string, unknown>[]) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof window.setTimeout> | undefined;
    const update = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const boundaries = rows.flatMap(row => {
        const window = qrWindow(row, current);
        return [window.start, window.cutoff];
      }).filter(time => Number.isFinite(time) && time > current);
      timer = boundaries.length ? window.setTimeout(update, Math.min(Math.min(...boundaries) - current, 2_147_483_647)) : undefined;
    };
    // Reconcile refreshed rows after commit, then wake at each exact boundary.
    timer = window.setTimeout(update, 0);
    window.addEventListener("focus", update);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [rows]);
  return now;
}
