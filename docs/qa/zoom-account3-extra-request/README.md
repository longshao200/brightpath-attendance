# Zoom Account 3 Extra request: payload and provider lifecycle

Class `27486564-758d-47b5-ba2e-9b64f253312b`, Extra bookings 9, 16, 23 and 30 Dec 2026.

QA families: ZM-01, ZM-05, ZM-06, LES-02, RF-01. Source-level evidence only. Nothing here is a real Zoom or staging PASS.

## Root cause 1: "Select valid Start and End Times."

PostgreSQL `time` columns reach the browser as `HH:MM:SS`. `ScheduleLessonDialog` used `String(classRow.start_time)` as the default of a `type="time"` input, so an untouched field posted `16:00:00`. The Zoom Schedule form forwarded it unchanged and `validateZoomBookingInput` accepts only `HH:MM`. Validation errors were also returned as HTTP 500.

Fix: default values are sliced to `HH:MM`; the submit route normalizes a whole-minute `HH:MM:00` to `HH:MM` (`normalizeZoomWallClock`); real seconds, blank and malformed values are still rejected, now with HTTP 400.

## Why the Extras stay BOOKED / DISABLED with no lesson ID

By design an approved Extra moves one completed, attendance-closed Regular occurrence of the same Weekly Slot's Zoom series (one PATCH on that occurrence, never a POST). Until a source exists, or while another operation owns the series, the booking stays `BOOKED` / `DISABLED`.

The receipt `zoom-extra-move:<id>` is written `MUTATING` before the PATCH. If the PATCH fails or times out and the follow-up GET does not show the exact target occurrence, the receipt stays `MUTATING`, the series lock `zoom-v3-lock:<account>:<meeting>` stays owned by that receipt, and no second write is issued. The other Extras on the same meeting then wait on that lock. If the provider later shows the exact occurrence, the next processor run publishes from GET alone and releases the lock. Both paths are covered in `tests/zoom-extra-account3.test.mjs`.

## Not determined from the repository

Why the 23 Dec PATCH did not take effect on Account 3 needs provider-side evidence: the `brightpath_zoom_http_timing` log lines for `ZOOM_ACCOUNT_3` (method PATCH, `occurrence: true`, status), and a GET of the meeting with `show_previous_occurrences=true`. Re-issuing the same occurrence PATCH after a conclusive "unchanged" GET would change the current "never repeat a write" rule, so it is left for an explicit decision.
