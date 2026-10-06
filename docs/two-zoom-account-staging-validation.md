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
