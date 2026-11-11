// Shared UI module: rendered for both Main Admin and Teacher. Role-specific
// behaviour inside these components is driven by explicit props
// (role / currentUser) and server-scoped data, never by module location.
export { ApplicationSidebar } from "@/components/application-sidebar";
export { TeacherTimetable } from "@/components/teacher-timetable";
export { ZoomSchedule, type ZoomBookingContext } from "@/components/zoom-schedule";
export { ReportsV2 } from "@/components/reports-v2";
export { NAVIGATION_ICONS, navigationItems, type NavigationItem } from "@/components/shared/role-navigation";
