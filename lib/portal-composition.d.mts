import type { NavigationModule, NavigationRole, NavigationUser, NavigationView } from "./role-navigation.mjs";

export type PortalId = "legacy" | "teacher" | "admin";
export type PortalComposition = Readonly<{
  id: PortalId;
  label: string;
  /** false only for the legacy website: no additional client-side portal guard. */
  enforced: boolean;
  actorRoles: readonly NavigationRole[];
  excludedModules: readonly NavigationModule[];
}>;

export const LEGACY_PORTAL: PortalComposition;
export const TEACHER_PORTAL: PortalComposition;
export const ADMIN_PORTAL: PortalComposition;
export const PORTAL_COMPOSITIONS: Readonly<Record<PortalId, PortalComposition>>;
export function portalAcceptsUser(portal: PortalComposition | null | undefined, user: NavigationUser | null | undefined): boolean;
export function portalExcludesView(portal: PortalComposition | null | undefined, view: NavigationView | string): boolean;
export function portalAllowsView(portal: PortalComposition | null | undefined, user: NavigationUser | null | undefined, view: NavigationView | string): boolean;
export function portalRejectionMessage(portal: PortalComposition | null | undefined): string;
