# Replacement Cancel after its scheduled start (PR B)

Status: source implemented on `claude/replacement-cancel-after-start` (stacked on the cleanup PR A). Not merged, not deployed,
no Staging QA yet.

## Approved rule (user, 2026-11-17)
A Zoom Schedule (V3) Replacement stays cancellable before its start, after its start, while in progress, and after it ended
without Attendance. Decision for a started Replacement whose original Regular has already passed: **Reschedule in place**
(chosen option), plus a plain Cancel that keeps the Regular REPLACED and does not touch Zoom.

## Root cause of the block
`lib/zoom-lifecycle-v3.ts` rejected every non-Soft kind when the target **or** source start was `<= now`. For
`CANCEL_REPLACEMENT`, `before` is the Replacement's own occurrence (started) and `after` is the original Regular (usually
already past for a make-up lesson), so a started Replacement could never be cancelled. `app/api/app/route.ts`
`cancel_lesson` also rejected any lesson dated before today, and the UI offered no Cancel once a lesson had ended.

## New behaviour
| Replacement state | Original Regular | Cancel | Zoom |
|---|---|---|---|
| Future | any | existing behaviour | existing (PATCH back if Regular is future) |
| Started / in progress / ended, no Attendance | still in the future | allowed; Regular restored ACTIVE | one PATCH of the exact occurrence back to the Regular's time |
| Started / in progress / ended, no Attendance | already passed | allowed; Replacement CANCELLED, Regular stays REPLACED | **no write** (read-only verification); booking CANCELLED, provider fields unchanged |
| OPEN Attendance | any | blocked ("Attendance is already open…"), records untouched | none |
| CLOSED Attendance / COMPLETED | any | blocked (historical protection) | none |

**Reschedule** (Cancel dialog → Reschedule, action `reschedule_replacement`): moves the same ACTIVE Zoom V3 Replacement to a
future date and time, also after its start, through the normal V3 EDIT path. It keeps the same lesson ID, original Regular
linkage, account, meeting, link and occurrence, and makes one occurrence PATCH that is GET-verified with sibling checks. Before
anything else, the target must be in the future and free on the same Zoom account (same occupancy rules as recovery), and no
Attendance Session may exist. Teachers need exact lesson access (and access to the original Regular), as for Cancel.
Zoom reads for post-start Cancel/Reschedule use the existing read-only `show_previous_occurrences=true`, because Zoom omits
started occurrences by default.

Unchanged: auto-finalizer, Attendance creation/finalization, Regular/Extra/Substitute rules (ended Regular and past Extra still
blocked), legacy cross-account Zoom Replacements (one-off meeting; ended ones still blocked — not changed without verifying a
provider delete of an ended meeting), Google Calendar behaviour, Class Model V2, Weekly Slots.

An occurrence that was already auto-finalized (COMPLETED) is not cancellable through this path; correcting a not-held but
finalized lesson needs a separately authorized correction workflow (see `lesson-lifecycle-redesign-proposal.md`).
