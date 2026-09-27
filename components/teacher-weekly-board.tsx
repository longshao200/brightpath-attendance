"use client";

import { TeacherTimetable } from "@/components/teacher-timetable";
import type { TimetableLesson } from "@/lib/timetable";

export function TeacherWeeklyBoard(props: {
  teacherId: string | null;
  teachers: Record<string, unknown>[];
  classes: Record<string, unknown>[];
  upcoming: Record<string, unknown>[];
  attendanceLessons: Record<string, unknown>[];
  weekStart: string;
  setWeekStart: (value: string) => void;
  openLesson: (lesson: TimetableLesson) => void;
}) {
  return <TeacherTimetable role="TEACHER" effectiveTeacherId={props.teacherId} setTeacherId={() => undefined} teachers={props.teachers} classes={props.classes} upcoming={props.upcoming} attendanceLessons={props.attendanceLessons} weekStart={props.weekStart} setWeekStart={props.setWeekStart} openLesson={props.openLesson} />;
}
