# Zoom Schedule Phase 4 manual staging checklist

Do not run this checklist in production. Apply the reviewed staging migrations
before testing, and do not deploy automatically from this document.

## Card and resource UX

- Open a week containing only an Account 1 lesson in one interval. Confirm the
  card uses the near-full day-column width and Class, time, Teacher, type, and
  compact `Zoom Account 1` metadata are readable.
- Repeat with only an Account 2 lesson and confirm no empty permanent half-lane
  remains.
- Create an Account 1 and Account 2 overlap. Confirm both cards use stable
  parallel lanes and remain independently clickable.
- Check a partial overlap and a back-to-back pair. Confirm the overlap is clear
  and the back-to-back cards remain full width.
- Open each card and confirm Class, subject, Teacher, type, account, date, time,
  status, and safe meeting identifier details.

## Teacher

- Sign in as an enabled Teacher and confirm the header reads
  `2 accounts · one meeting each`.
- Open a slot with one busy account. Confirm Busy is disabled and the sole
  available account is visibly Selected.
- Open a slot with both accounts available, switch between them, and confirm
  only one remains Selected.
- Submit an Extra and a Replacement request. Confirm the chosen account is
  retained, status remains PENDING, and neither Zoom account receives a meeting.
- Confirm the Teacher cannot approve, reject, or access provider controls.

## Main Admin

- Direct-create one Extra on Account 1 and one on Account 2. Confirm the
  permanent Class Teacher remains assigned and each request becomes BOOKED
  without an Admin-facing pending step.
- Approve a Teacher request while its requested account remains free.
- Make the requested account busy before approving another request. Confirm it
  becomes disabled and approval requires explicitly choosing the available
  alternate account.
- Occupy both accounts and confirm FULL disables create and approval.

## Provider and retry safety

- In each Zoom account, confirm the created one-off meeting exists only in the
  selected account and matches the requested date and time.
- Confirm the booking stores the exact provider account and meeting ID.
- Retry the same approval/direct-create mutation ID and confirm no duplicate
  Zoom meeting appears.
- Simulate provider create and verification failures. Confirm the booking does
  not become BOOKED and remains recoverable without exposing credentials.
- Cancel a provider-backed Extra and confirm only its exact Zoom meeting is
  removed, the lesson remains CANCELLED, capacity is released, and Restore is
  unavailable.

## Replacement lifecycle

- Approve a Replacement and confirm its one-off meeting uses the selected
  account only after provider verification; then confirm the exact original
  Regular becomes REPLACED.
- Cancel the Replacement and confirm its exact meeting is removed and the exact
  future/current original Regular returns to ACTIVE.
- Repeat with an already-ended original and confirm no future lesson is created.

## Regression

- Exercise Zoom Import for both accounts without changing Link/Ignore behavior.
- Check recurring Zoom Class create, edit, archive, restore, provider-missing,
  recreation, and permanent removal.
- Confirm normal Zoom Schedule refresh makes no provider reads.
- Smoke-test Google Calendar lifecycle, Timetable, account recovery, stale-load
  protection, mutation serialization, and the Wrangler strict deployment check.
