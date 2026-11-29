import { PLATFORM_LABELS, normalizePlatform } from './platform.mjs';

/**
 * Lesson-level Platform resolution.
 *
 * A Regular lesson always inherits its Weekly Slot / Class Platform. A one-off
 * Replacement or Extra may store an explicit override on lesson_instances
 * (platform_type / platform_other_name). NULL keeps the legacy inherited value,
 * so historical rows behave exactly as before.
 */
export const LESSON_PLATFORM_TYPES = Object.keys(PLATFORM_LABELS);

/** Effective Platform type for `li` joined to `ws` (its Weekly Slot) and `c` (its Class). */
export function lessonPlatformTypeSql(li = 'li', ws = 'ws', c = 'c') {
  return `COALESCE(${li}.platform_type,${ws}.platform_type,${c}.platform_type)`;
}

/** Effective "Other" name; an explicit lesson override never borrows the slot/class name. */
export function lessonPlatformOtherNameSql(li = 'li', ws = 'ws', c = 'c') {
  return `CASE WHEN ${li}.platform_type IS NOT NULL THEN ${li}.platform_other_name ELSE COALESCE(${ws}.platform_other_name,${c}.platform_other_name) END`;
}

/** True when the lesson's effective Platform is Zoom. */
export function lessonIsZoomSql(li = 'li', ws = 'ws', c = 'c') {
  return `${lessonPlatformTypeSql(li, ws, c)}='ZOOM'`;
}

/** True when a lesson stores an explicit non-Zoom override (never a Zoom provider resource). */
export function lessonHasNonZoomOverrideSql(li = 'li') {
  return `(${li}.platform_type IS NOT NULL AND ${li}.platform_type<>'ZOOM')`;
}

function platformOf(row) {
  if (!row?.platform_type) return null;
  const platformType = String(row.platform_type);
  return { platformType, platformOtherName: platformType === 'OTHER' ? String(row.platform_other_name ?? '').trim() || null : null };
}

/** JS mirror of the SQL resolver: lesson override, then Weekly Slot, then Class. */
export function effectiveLessonPlatform(lesson, slot, classRow) {
  return platformOf(lesson?.platform_type ? lesson : null)
    ?? platformOf(slot?.platform_type ? slot : null)
    ?? platformOf(classRow)
    ?? { platformType: 'OTHER', platformOtherName: null };
}

/**
 * Confirmed default rule for the Schedule Lesson form:
 * - Replacement: the exact original Regular lesson's effective Platform.
 * - Extra: the Class / Weekly Slot effective Platform. When the Class's active
 *   Weekly Slots share one Platform that value is used; otherwise the Class
 *   Platform (saved from the first Weekly Slot) applies.
 * No Teacher-level Platform setting exists or is consulted.
 */
export function defaultScheduleLessonPlatform({ type, originalLesson, classRow, weeklySlots = [] }) {
  if (type === 'REPLACEMENT') return originalLesson ? platformOf(originalLesson) ?? effectiveLessonPlatform(null, null, classRow) : null;
  const active = weeklySlots.filter((slot) => String(slot.class_id) === String(classRow?.id) && String(slot.status ?? 'ACTIVE') === 'ACTIVE');
  const distinct = [...new Map(active.map((slot) => {
    const platform = platformOf(slot) ?? { platformType: 'OTHER', platformOtherName: null };
    return [`${platform.platformType}:${platform.platformOtherName ?? ''}`, platform];
  })).values()];
  return distinct.length === 1 ? distinct[0] : effectiveLessonPlatform(null, null, classRow);
}

/**
 * Server-side parsing of an optional submitted Platform. Returns null when the
 * client did not submit one (legacy clients keep inherited behaviour).
 */
export function requestedLessonPlatform(body) {
  if (body?.platformType == null || String(body.platformType).trim() === '') return null;
  return normalizePlatform(body.platformType, body.platformOtherName);
}
