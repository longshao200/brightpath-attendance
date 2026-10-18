# Zoom Replacement source-lesson selection

Date: 3 October 2026. Scope: staging source only. No deployment, production access, schema change, or migration was performed.

## Previous model

The Zoom booking drawer asked the user to enter an arbitrary **Regular lesson being replaced** date. Submission checked only that the date matched the Class weekday and had no existing Replacement. Approval could synthesize a missing Regular lesson from that date. The request therefore did not carry an authoritative lesson instance identity.

## New model

The Zoom Schedule GET returns `replacementSourceLessons`, selected exclusively from already-materialized `lesson_instances` rows. The source query covers Malaysia today through day 55 (eight weeks inclusive), joins an Active Zoom Class, and is restricted to the current Teacher unless the actor is Main Admin.

Eligible rows must be future/current `REGULAR` lessons with `ACTIVE` status. The query and shared eligibility filter exclude a CLOSED Attendance Session, an existing non-cancelled Replacement linked by `replaces_lesson_id` or original date, and an existing PENDING/BOOKED Zoom Replacement request. CANCELLED, REPLACED, past, non-Regular, archived-Class, and out-of-window rows therefore never appear.

The drawer now presents a compact **Replacement for** selector displaying the authoritative lesson date and time. Each option value is the exact `lesson_instances.id`; changing Class clears the selection. If no rows qualify, the drawer displays **No eligible upcoming lessons are available to replace** and does not fall back to a date input. The separate replacement Date, Start time, and End time controls are unchanged.

## Server validation and persistence

Submission treats `originalLessonId` as untrusted. It verifies the exact ID belongs to the submitted Class, is an Active Regular lesson of an Active Zoom Class, is not past, has no CLOSED Attendance, and has neither an existing Replacement nor another open Replacement booking. The authoritative row supplies `original_occurrence_date`; the browser does not supply it.

The original implementation stored the authoritative source date and an audit receipt containing the exact source ID. Migration `0021_zoom_replacement_source_identity` now also persists `original_lesson_id`, so live requests reserve the exact Regular occurrence rather than every slot on the same Class/date. At approval, BrightPath resolves that exact materialized Regular row and repeats all eligibility checks while excluding the current booking; legacy requests without the new ID retain conservative date-based handling. Approval atomically marks the exact source row `REPLACED` and inserts the new lesson as `type='REPLACEMENT'` with both `original_occurrence_date` and exact `replaces_lesson_id`.

Zoom capacity, strict overlap behavior, configurable concurrent-room capacity, Teacher ownership, and the PENDING/BOOKED approval lifecycle are unchanged. No Zoom provider resource is created by this booking path. Google Calendar behavior is also unchanged: Zoom-approved bookings remain explicitly disabled for lesson-level Calendar sync, while the separate Class scheduling flow retains its exact-ID original cleanup and Replacement preference behavior.

## Remaining risk

The pending booking table has no source lesson ID column. Under the no-schema/no-migration constraint, pending requests retain the authoritative original date and approval re-resolves the materialized Regular row by Class/date. This is safe under the product invariant of one Regular occurrence per Class/date, but a future schema change could persist `original_lesson_id` directly for stronger auditability.
