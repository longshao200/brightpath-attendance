export type LessonPlatform = { platformType: string; platformOtherName: string | null };
export const LESSON_PLATFORM_TYPES: string[];
export function lessonPlatformTypeSql(li?: string, ws?: string, c?: string): string;
export function lessonPlatformOtherNameSql(li?: string, ws?: string, c?: string): string;
export function lessonIsZoomSql(li?: string, ws?: string, c?: string): string;
export function lessonHasNonZoomOverrideSql(li?: string): string;
export function effectiveLessonPlatform(lesson: Record<string, unknown> | null | undefined, slot: Record<string, unknown> | null | undefined, classRow: Record<string, unknown> | null | undefined): LessonPlatform;
export function defaultScheduleLessonPlatform(input: { type: string; originalLesson?: Record<string, unknown> | null; classRow?: Record<string, unknown> | null; weeklySlots?: Record<string, unknown>[] }): LessonPlatform | null;
export function requestedLessonPlatform(body: Record<string, unknown> | null | undefined): LessonPlatform | null;
