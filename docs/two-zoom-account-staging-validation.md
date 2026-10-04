# Two-Zoom-account staging validation checklist

Run this checklist manually against staging after deployment. Do not use production.

## Phase 2 — Zoom Schedule

- [ ] Confirm one active Regular Class mapped to **Zoom Account 1** shows that account label, Class, Subject, Teacher, type, and time.
- [ ] Confirm one active Regular Class mapped to **Zoom Account 2** shows the corresponding details.
- [ ] Open an interval where only Zoom Account 1 is busy; confirm Account 1 is Busy, Account 2 is Available, and `1 / 2 occupied` is shown.
- [ ] Open an interval where only Zoom Account 2 is busy; confirm the inverse state.
- [ ] Open an interval where both accounts are busy; confirm both cards remain visible and the drawer shows `FULL` and `2 / 2 occupied`.
- [ ] Open an empty interval; confirm both accounts are Available and no booking account is automatically selected.
- [ ] Confirm an unassigned historical Extra/Replacement remains visibly “Account not assigned” and does not mark either account Busy.
- [ ] Verify the Teacher view exposes account availability but no approval controls or provider credentials.
- [ ] Verify the Main Admin view exposes the same resource view plus the existing approval/direct-create controls.
- [ ] Confirm back-to-back meetings do not mark each other as overlapping.

## Phase 3 — Import from Zoom

- [ ] Load at least one recurring series from Zoom Account 1.
- [ ] Load at least one recurring series from Zoom Account 2.
- [ ] Confirm both appear in one workspace under their respective account sections.
- [ ] Import one Account 1 series with a selected Teacher and required Subject.
- [ ] Import one Account 2 series with a different Teacher and required Subject.
- [ ] Confirm each action creates one BrightPath Class and no new Zoom provider meeting.
- [ ] Link one recurring series to an explicitly selected compatible existing Zoom Class.
- [ ] Ignore one series, refresh, and confirm its child occurrences remain hidden only in that account.
- [ ] Refresh after imports and confirm candidates show Already imported/Linked without duplicate Classes or mappings.
- [ ] Temporarily test one account with invalid staging credentials; confirm the healthy account remains usable and the failed section exposes only a safe error and Retry action.
- [ ] Confirm one-off/unsupported meetings cannot be selected for recurring Class bulk import.
