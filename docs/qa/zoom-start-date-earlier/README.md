# Moving a Start Date earlier does not add the lesson on Zoom

Status: bug confirmed with a fake Zoom, not fixed. Checked on main `9fd62db` on 2027-01-01. Not tried on real Zoom.

![The Start Date moves from 8 Jan to 1 Jan, the check misses it, and Zoom has no 1 Jan lesson](diagram.png)

The dates in the diagram are examples.

## What happens

Edit Class moves a Zoom row's Start Date earlier and leaves its End Date, weekday and time alone. BrightPath adds the earlier lessons. Zoom does not get them, but the sync answers `MATCHED`.

Cancelling one of those Regular lessons is then refused with "The exact eligible occurrence is missing or ambiguous.", because the lesson is not on Zoom.

## Results

All runs used `zoomRepairFixture` with a weekly meeting of ten lessons. The End Date stayed the same.

| Case | Zoom follows | Series PATCH sent |
|---|---|---|
| First import, same Start Date | yes | 1 |
| First import, Start Date one week earlier | yes | 1 |
| First import, Start Date one week later | yes | 1 |
| Edit after import, one week later | yes, the early lesson is deleted | 0 |
| Edit after import, one week earlier | **no, reports `MATCHED`** | 0 |
| Permanent Remove, then import the same meeting one week earlier | **no, reports `MATCHED`** | 0 |

Moving the Start Date later and then back works, because the deleted day is saved in `previous.deleted`.

## Cause

`planSharedMeeting` in `lib/zoom-shared-meeting.mjs` sets `needsPatch`. With a saved state (`previous`) it compares the weekdays, time, duration and last lesson (`through`), plus days BrightPath deleted earlier. It never compares the first lesson. The check for lessons missing on Zoom runs only when there is no saved state.

The saved state is the `ZOOM_OCCURRENCE_OVERRIDE` row, keyed by Zoom account and meeting ID. In the re-import test the new Class was still planned as if the meeting had been synced before.

## Reproduce

```bash
node docs/qa/zoom-start-date-earlier/repro.mjs
```

The second line prints `false`. It should be `true`.

## For the fix

- With a saved state, a lesson that should run but is not on Zoom needs a series PATCH of the same meeting. Never create a new meeting.
- Lessons missing on purpose must not trigger it on every save: lessons cancelled in BrightPath, lessons a Replacement took over, and days lent to an Extra. After a PATCH, cancelled days must be removed from Zoom again, as `reconcileSharedMeeting` does now.
- A save that changes nothing must still send nothing to Zoom.
- Comparing the first planned date with the first saved date is not enough on its own, because the first saved date falls into the past as weeks go by.
- Add tests for both failing rows above, in SQLite and PostgreSQL, and for a cancelled lesson that stays off Zoom. Update the Zoom weekly meeting row in `docs/qa/change-impact-map.md`.

QA families: CLS, LES, TIM, RF, ZM.

## Outside this bug

- Classes that already miss lessons on Zoom are not repaired by the fix. They need a separate check.
- Whether Cancel should work in BrightPath when Zoom has no such lesson is an open owner decision.
