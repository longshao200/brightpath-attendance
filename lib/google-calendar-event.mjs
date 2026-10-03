export const GOOGLE_CALENDAR_TIME_ZONE = "Asia/Kuala_Lumpur";

export function isGoogleSyncableLesson(lesson) {
  return (lesson.type === "REGULAR" || lesson.type === "EXTRA" || lesson.type === "REPLACEMENT") && lesson.status === "ACTIVE";
}

export function googleEventIdForLesson(lessonInstanceId, mappingGeneration = "") {
  const normalized = `${lessonInstanceId}${mappingGeneration}`.toLowerCase().replace(/[^a-v0-9]/g, "");
  return `brightpath${normalized}`.slice(0, 1024);
}

function localDateTime(date, time) {
  return `${date}T${String(time).slice(0, 5)}:00`;
}

function nextDate(date) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export function buildGoogleLessonEvent(lesson) {
  const startTime = String(lesson.start_time).slice(0, 5);
  const endTime = String(lesson.end_time).slice(0, 5);
  const endDate = endTime <= startTime ? nextDate(lesson.lesson_date) : lesson.lesson_date;
  return {
    summary: `${lesson.class_name} - ${lesson.subject}${lesson.type === "EXTRA" ? " [EXTRA]" : lesson.type === "REPLACEMENT" ? " [REPLACEMENT]" : ""}`,
    description: `BrightPath Tuition Centre\nClass: ${lesson.class_name}\nSubject: ${lesson.subject}\nType: ${lesson.type}`,
    start: { dateTime: localDateTime(lesson.lesson_date, startTime), timeZone: GOOGLE_CALENDAR_TIME_ZONE },
    end: { dateTime: localDateTime(endDate, endTime), timeZone: GOOGLE_CALENDAR_TIME_ZONE },
    extendedProperties: {
      private: {
        brightpath_lesson_instance_id: String(lesson.id),
        brightpath_class_id: String(lesson.class_id),
        brightpath_teacher_id: String(lesson.teacher_id),
      },
    },
  };
}
