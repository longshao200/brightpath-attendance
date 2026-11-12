"use client";
// Teacher Portal application composition (Phase 4). The shared workspace core with the
// Teacher portal policy and NO Main Admin module: Teachers management, Recovery Center
// and Enter Teacher View are not part of this application or its bundle. Only a real
// Teacher actor is rendered; the Shared API (TeacherPortalApi audience) stays
// authoritative for every request.
import { BrightPathWorkspace } from "@/components/workspace/brightpath-workspace";
import { TEACHER_PORTAL } from "@/lib/portal-composition.mjs";

export function TeacherPortal({ reportPage }: { reportPage?: "home" | "results" }) {
  return <BrightPathWorkspace portal={TEACHER_PORTAL} reportPage={reportPage} />;
}
