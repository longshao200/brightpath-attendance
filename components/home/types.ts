

export type User = {
  id: string;
  username: string;
  role: "MAIN_ADMIN" | "TEACHER";
  teacherId: string | null;
  actorRole: "MAIN_ADMIN" | "TEACHER";
  viewingAsTeacher: { id: string; name: string } | null;
  zoomSchedulingEnabled?: boolean;
};
export type Data = {
  user: User;
  summary: {
    students: number;
    teachers?: number;
    classes: number;
    attendanceRate: number | null;
  };
  teachers: Record<string, unknown>[];
  students: Record<string, unknown>[];
  classes: Record<string, unknown>[];
  removedClasses: Record<string, unknown>[];
  classStudents: Record<string, unknown>[];
  upcoming: Record<string, unknown>[];
  attendanceLessons: Record<string, unknown>[];
  sessions: Record<string, unknown>[];
  history: Record<string, unknown>[];
  historyRecords: Record<string, unknown>[];
  removedAttendance?: Record<string, unknown>[];
  classTeachers: Record<string, unknown>[];
  weeklySlots: Record<string, unknown>[];
  slotTeachers: Record<string, unknown>[];
  slotProviderMappings: Record<string, unknown>[];
  legacyZoomMappings: Record<string, unknown>[];
};

export type WeeklySlotDraft = { id: string; weekday: number; startDate: string; endDate?: string; endDateFromZoom?: boolean; endDateAuto?: boolean; zoomExpiryDate?: string; startTime: string; endTime: string; platformType: string; platformOtherName: string; meetCode?: string; providerAccountKey: string; status: "ACTIVE" | "DISABLED"; teacherIds: string[]; assignmentMode?: "FIXED" | "TEAM"; legacyMappingSource?: boolean };
export type ImportClassDraft = { mutationId: string; name: string; subject: string; teacherIds: string[]; weeklySlots: WeeklySlotDraft[]; importSource: { providerAccountKey: string; meetingId: string; hostId: string; topic: string } };
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const PLATFORM_OPTIONS = [["ZOOM", "Zoom"], ["MICROSOFT_TEAMS", "Microsoft Teams"], ["GOOGLE_MEET", "Google Meet"], ["OTHER", "Other"]] as const;
export const APP_MUTATION_SIGNAL = "brightpath:authoritative-mutation";