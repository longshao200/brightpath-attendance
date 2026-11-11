import { BarChart3, BookOpen, CalendarDays, History, LayoutDashboard, QrCode, RotateCcw, Settings, UserRoundPlus, Users, Video, type LucideIcon } from "lucide-react";
import { navigationLabel, visibleNavigationViews, type NavigationUser, type NavigationView } from "@/lib/role-navigation.mjs";

export const NAVIGATION_ICONS: Readonly<Record<NavigationView, LucideIcon>> = {
  dashboard: LayoutDashboard,
  timetable: CalendarDays,
  zoom: Video,
  students: Users,
  teachers: UserRoundPlus,
  classes: BookOpen,
  attendance: QrCode,
  history: History,
  reports: BarChart3,
  recovery: RotateCcw,
  settings: Settings,
};

export type NavigationItem = { id: NavigationView; label: string; icon: LucideIcon };

/** Sidebar items the effective role may navigate to, in sidebar order. */
export function navigationItems(user: NavigationUser | null | undefined): NavigationItem[] {
  return visibleNavigationViews(user).map((id) => ({ id, label: navigationLabel(id, user), icon: NAVIGATION_ICONS[id] }));
}
