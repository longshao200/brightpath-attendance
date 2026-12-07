# Zoom Extra approved but not published (Class 27486564-758d-47b5-ba2e-9b64f253312b)

QA families: ZM-05, ZM-06, LES-02, CLS-03, RF-01. Source and read-only staging database evidence only. No real Zoom or Worker log evidence was available to this investigation, and no provider write, receipt change or lock release was made.

## Confirmed from the staging database (read-only SELECT)

- Active Zoom slot `0052c9c8…`: Monday 10:30–11:30, 7–28 Dec, mapped to Zoom Account 3 meeting `89298960533`.
- Slot `a4b3670b…`: Wednesday 10:30–11:30, status `DISABLED`; its 9, 16, 23 and 30 Dec Regular lessons are CANCELLED.
- The four Extra bookings (Wed 9, 16, 23, 30 Dec at 10:30) are `BOOKED` / `DISABLED` with no lesson and no meeting ID. They target exactly the cancelled Wednesday times.
- Receipt `zoom-extra-move:5a833b35…` (23 Dec) is `MUTATING`, created 2026-12-07 03:45:43 UTC (11:45 MYT, after the 10:30–11:30 source lesson ended). Source: Regular 7 Dec, occurrence `1796610600000`. Target: Wed 23 Dec 10:30 = `1797993000000`. The lock `zoom-v3-lock:ZOOM_ACCOUNT_3:89298960533` is owned by that receipt.
- The receipt's own pre-PATCH sibling snapshot already contains an occurrence at 9, 16, 23 and 30 Dec 10:30 (`1796783400000`, `1797388200000`, `1797993000000`, `1798597800000`). The Zoom series still holds the Wednesday occurrences although BrightPath disabled the Wednesday slot. Occurrence IDs in this series are start-time milliseconds, so the 23 Dec target ID was already held by the leftover Wednesday occurrence.
- The 9 Dec Google Meet Extra is a separate ACTIVE lesson instance and is not linked to any booking.

## Further evidence (read-only, same staging database)

- Occurrence IDs are the occurrence start time in milliseconds. The published Account 1 Extra shows it: its source occurrence `1796033400000`-style ID changed to the new start-time ID `1796119200000` after a successful PATCH. A successful move to 23 Dec 10:30 on Account 3 would therefore need ID `1797993000000`, which the receipt's own snapshot shows already belongs to another occurrence. Proven: the identities collide. Not proven: Zoom's response (rejection or a duplicate).
- The series has `end_times: 50` and `weekly_days: "2,4"` (Monday and Wednesday), so the 50-occurrence list cap is not involved.
- The processor still ticks every minute (`updated_at` of the four bookings moves), so the stuck state is repeated verification, not a stopped worker.
- A fifth unpublished Extra exists in another class (Account 1, 30 Nov 22:00, no receipt). Its time passed before any completed Regular lesson existed, so it can never publish and sat at `BOOKED`. Same symptom, no provider involvement.
- The only completed source (7 Dec) went to the 23 Dec booking, not the earliest (9 Dec): sources were assigned in rotating `updated_at` order, not by target date.
- The Worker already publishes `approve` through the `app` and `zoom` update scopes after a verified publication, so Class Detail refreshes; this is now asserted.

## Cause

1. BrightPath's occupancy check is local only. A disabled slot's leftover Zoom occurrence is invisible to it, so the approval was accepted and the receipt moved to MUTATING.
2. Moving the 7 Dec occurrence onto an occupied time cannot be verified: either Zoom rejects the PATCH (provider state unchanged) or two occurrences start at the target (`targets.length !== 1`). Both leave the receipt `MUTATING`, which by design keeps the series lock and forbids a second write.
3. 9, 16 and 30 Dec have no receipt: the only completed, closed Regular source (7 Dec) is claimed by 23 Dec, the series lock is held, and their own targets are occupied by leftover Wednesday occurrences as well.
4. Which of the two outcomes in (2) happened is not determined. It needs the `brightpath_zoom_http_timing` Worker lines for `ZOOM_ACCOUNT_3` (PATCH, `occurrence: true`, status) around 03:45 UTC on 7 Dec, and a read-only GET of the meeting with `show_previous_occurrences=true`.

## Source changes in this branch

- Before any claim, receipt or lock exists, a read-only GET checks for another active occurrence at the target start (and again for a resumed PREPARED receipt). If one exists the Extra is blocked with a clear message and nothing is sent to Zoom. A blocked target no longer holds the only completed source.
- Within a processing batch, the Extra due first is served first.
- The approve and status responses include `published`. A BOOKED Extra whose time has passed with no Zoom activity is labelled expired.
- The unverified-PATCH message now states how many occurrences were found at the target time.
- The Zoom Schedule projection marks a BOOKED Extra without a lesson as `awaiting_provider` with `provider_confirmation` of `PENDING`, `PUBLISHING` or `PROVIDER_UNCONFIRMED` (from the receipt phase only). The board shows a dashed "Awaiting Zoom confirmation" card, the drawer reads "Approved · awaiting zoom confirmation" and the meeting line says it is not a scheduled lesson until Zoom is verified. Published lessons are unchanged.
- Class Detail reads lesson rows only, so an unpublished booking never appears there, and a published Extra appears with Zoom platform, teacher, date and time.

## Proposed recovery (needs approval; not implemented, nothing executed)

1. Read-only GET of meeting `89298960533` with `show_previous_occurrences=true`, compared with the receipt's `before`, `after` and sibling snapshot.
2. If the 7 Dec occurrence is unchanged and nothing else moved, the PATCH was not applied. Approve a recovery rule that marks that receipt abandoned and releases its claims and lock without any provider write, then reprocess.
3. If exactly one occurrence with an ID outside the snapshot sits at the target, the existing GET-only verification publishes it.
4. If two occurrences share the target time, reconcile in Zoom first (a provider write that needs separate approval).
5. Decide the rule for leftover occurrences of a disabled slot: remove them from Zoom, or adopt the existing occurrence as the Extra target. Until then the preflight blocks these four Extras.
