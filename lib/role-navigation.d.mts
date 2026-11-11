export type NavigationRole = "MAIN_ADMIN" | "TEACHER";
export type NavigationView = "dashboard" | "timetable" | "zoom" | "students" | "teachers" | "classes" | "attendance" | "history" | "reports" | "recovery" | "settings";
export type NavigationModule = "admin" | "teacher" | "shared";
export type NavigationUser = {
  role: NavigationRole;
  actorRole?: NavigationRole;
  viewingAsTeacher?: { id: string; name: string } | null;
  zoomSchedulingEnabled?: boolean;
};
export type NavigationContext = {
  role: NavigationRole | null;
  actorRole: NavigationRole | null;
  portal: "admin" | "teacher" | null;
  viewingAsTeacher: boolean;
};

export const NAVIGATION_VIEWS: readonly NavigationView[];
export const NAVIGATION_LABELS: Readonly<Record<NavigationView, string>>;
export const NAVIGATION_MODULES: Readonly<Record<NavigationView, NavigationModule>>;
export function isNavigationView(value: unknown): value is NavigationView;
export function navigationRole(user?: NavigationUser | null): NavigationRole | null;
export function canAccessNavigationView(user: NavigationUser | null | undefined, view: NavigationView): boolean;
export function visibleNavigationViews(user?: NavigationUser | null): NavigationView[];
export function navigationLabel(view: NavigationView, user?: NavigationUser | null): string;
export function navigationTitle(view: NavigationView, user?: NavigationUser | null): string;
export function navigationContext(user?: NavigationUser | null): NavigationContext;
