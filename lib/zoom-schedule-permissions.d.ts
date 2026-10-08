export type ZoomScheduleUser = { role: "MAIN_ADMIN" | "TEACHER"; teacherId?: string | null };
export type ZoomSchedulePermissions = {
  roleKnown: boolean;
  canApprove: boolean;
  canRequest: boolean;
  canCancelRequest(requesterTeacherId: unknown): boolean;
};
export function zoomSchedulePermissions(user?: ZoomScheduleUser | null): ZoomSchedulePermissions;

export const zoomBookingTeacherScope: string;
export const zoomBookableClassScope: string;
