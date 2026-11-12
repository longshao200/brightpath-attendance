"use client";
// Main Admin Portal application composition (Phase 5). The shared workspace core with
// the Admin portal policy and the Main Admin module (Teachers, Recovery Center, Enter
// Teacher View). Only a real Main Admin actor is rendered — including Enter Teacher
// View, which stays inside this portal. The Shared API (AdminPortalApi audience) stays
// authoritative for every request.
import { BrightPathWorkspace } from "@/components/workspace/brightpath-workspace";
import { mainAdminWorkspace } from "@/components/admin";
import { ADMIN_PORTAL } from "@/lib/portal-composition.mjs";

export function AdminPortal({ reportPage }: { reportPage?: "home" | "results" }) {
  return <BrightPathWorkspace portal={ADMIN_PORTAL} adminModule={mainAdminWorkspace} reportPage={reportPage} />;
}
