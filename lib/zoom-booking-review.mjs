import { weekdayFromCalendarDate } from './calendar-date.mjs';

// Navigation only: the authenticated schedule API remains the authority.
export function zoomBookingReviewTarget(search) {
  const params = new URLSearchParams(search);
  const bookingId = params.get('zoomBooking'), lessonDate = params.get('zoomDate');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookingId ?? '')) return null;
  try { weekdayFromCalendarDate(lessonDate); } catch { return null; }
  return { bookingId, lessonDate };
}
