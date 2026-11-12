"use client";
// Legacy monolithic website ("/"): the shared workspace core composed with the
// unchanged legacy portal policy and the Main Admin module, exactly as before the
// portal split. The Teacher and Admin portals compose the same core in apps/.
import { BrightPathWorkspace } from "@/components/workspace/brightpath-workspace";
import { mainAdminWorkspace } from "@/components/admin";
import { LEGACY_PORTAL } from "@/lib/portal-composition.mjs";

export default function Home({ reportPage }: { reportPage?: "home" | "results" } = {}) {
  return <BrightPathWorkspace portal={LEGACY_PORTAL} adminModule={mainAdminWorkspace} reportPage={reportPage} />;
}
