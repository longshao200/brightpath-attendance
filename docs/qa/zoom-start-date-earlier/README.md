# Moving a Start Date earlier does not add the lesson on Zoom

Status: found on main `9fd62db` on 2027-01-01 and fixed in the same pull request. Tested with a fake Zoom only. Staging and real Zoom: NOT RUN.

The diagram, results and cause below describe the code before the fix.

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

The Edit Class page normally sets a new End Date when the Start Date changes, and a new last lesson does update Zoom. The bug appears when the End Date ends up the same as before.

## Fix

`planSharedMeeting` now also asks for a series PATCH when a planned lesson was not in the last saved rows and Zoom does not hold it. It updates the same meeting and never creates one.

- A cancelled lesson was in the saved rows, so it is not treated as new. When the series is updated for another reason, the existing step removes the cancelled day from Zoom again.
- Saving the same schedule again sends nothing to Zoom.

Example with made-up data:

```bash
node docs/qa/zoom-start-date-earlier/repro.mjs
```

The second line printed `false` before the fix and prints `true` now.

Tests are in `tests/zoom-slot-reconciliation.test.mjs`: the planner, Edit Class with a cancelled lesson, and Permanent Remove followed by Import. The last two run on SQLite and PostgreSQL. All five fail on the old code.

QA families: CLS, LES, TIM, RF, ZM.

## Staging check after deployment

1. On a test Class with a weekly Zoom meeting, cancel one later lesson.
2. Move the Start Date one week earlier and set the End Date back to what it was. Save.
3. Zoom must show the new first lesson under the same Meeting ID, without the cancelled one.
4. Cancel the new lesson in BrightPath. It must be accepted.

## Not covered

- Classes that already miss lessons on Zoom are not repaired. They need a separate check.
- Whether Cancel should work in BrightPath when Zoom has no such lesson is an open owner decision.
