// Main Admin UI module. Components here render only for the effective
// MAIN_ADMIN role; the server still enforces Main Admin authorization.
// Composed by the Admin portal and the legacy website, never by the Teacher portal.
export { TeacherPermanentRemovalMenu } from "@/components/admin/teacher-permanent-removal-menu";
export { mainAdminWorkspace } from "@/components/admin/main-admin-workspace";
