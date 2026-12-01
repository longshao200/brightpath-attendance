# Zoom Import configured-host routing

Baseline main: `e578d017bae50badc7d972ccf718b722c9e7eb0c`.
Task branch: `codex/zoom-import-host-routing`.

## Contract and impact

Import preview resolves the selected provider's configured host with that provider's own OAuth token, then lists only that host's meetings. All four accounts reject meetings whose returned host differs. Import save independently resolves the host again and requires the submitted Host ID and actual meeting Host ID to match it, alongside the existing Meeting ID and schedule checks. Invalid, missing, ambiguous, inactive or ineligible hosts fail closed without choosing another organization user.

The existing resolver remains unchanged. Standalone Account 2 still resolves its existing Gmail in its own account context and supports Basic hosts. Account 4 resolves its same Gmail separately in the shared organization. No provider credentials, schema, existing mappings, repair actions or other Zoom workflows change.

Direct consumers: Import preview, Create Class review, import validation, `zoom_class_mappings`, and Weekly Slot provider mappings. Class Detail, Zoom Schedule and Timetable display the resulting persisted identity. Calendar synchronization is conditional on the existing save flag; ownership and sync code are unchanged. Historical attendance and session lesson notes must remain intact. No existing wrong-account mapping is repaired by this change.

Applicable QA IDs from the live coverage map: `ZM-01`, `ZM-02`, `ZM-03`, `ZM-08`, `CLS-01`, `CLS-02`, `RF-04`; downstream `TIM-01`. These IDs are acceptance coverage, not a claim of real staging PASS.

## Automated regression coverage

`tests/zoom-import-host-routing.test.mjs` exercises real route/provider helpers with simulated Zoom responses and SQLite/PostgreSQL:

- Shared organization returns multiple licensed users; each provider lists only its intended host.
- All four preview identities survive Create Class validation and database/Weekly Slot mapping.
- Legacy Account 2 retains Basic-host support and its independent identity.
- Missing, duplicate, inactive and ineligible hosts produce no fallback candidates or database writes.
- Forged/stale submitted and actual Host IDs are rejected before database writes.
- A recurring meeting whose detail host changes after listing is excluded.
- Existing mappings, attendance and lesson notes are preserved; no Zoom writes occur.

Existing host-routing and import regressions also cover resolver configuration errors, pagination, exact-account credentials, duplicate prevention and normal import review.

## Local validation — 2026-12-01

- Focused routing/import/provider regressions: **50 passed**, 0 failed.
- Final new routing test file (including foreign-host list/detail responses): **6 passed**, 0 failed.
- Updated legacy Import diagnostic and Account 3 identity fixtures: **82 passed**, 0 failed.
- Separate `npm run build`: **PASS**.
- Changed-file ESLint: **PASS**.
- `git diff --check` and conflict-marker scan: **PASS**.
- Full `npm test`: **FAIL**, 2,769 passed / 7 failed / 1 skipped. Two failures were legacy fixtures missing the newly required resolver; both were corrected and their 82-test focused rerun passed. The final fixture-only changes were not followed by another full-suite run.
- All five remaining failures were independently reproduced on unchanged baseline main in `outputs/zoom-import-host-routing/baseline`: missing `sqlite3` executable (`class-model-v2-foundation`), missing Chinese text in PDF extraction (`report-design-runtime`), staging migration runner exit-code expectation, and Windows Vite path resolution for Import and Zoom Schedule components. They remain baseline validation blockers, not PASS.
- Initial PR CI and the fixture-update head stopped at the strict inventory guard because the new file was not registered. The six passing tests were subsequently registered incrementally in shard 1, with measured timing and exact counts, following the existing manual-addition convention. No guard, existing count or approved skip was changed, and no full Linux rebalance is claimed. Inventory verification and validation-contract self-tests pass. Final-head hosted CI must be checked independently; no CI or staging PASS is inferred from local focused results.

Local logs (ignored artifacts): `outputs/zoom-import-host-routing/`. Draft review: https://github.com/longshao200/brightpath-attendance/pull/368. No merge/deploy. Next gate: final-head CI and owner review, then separately authorized staging deployment and provider QA.

## ChatGPT Work staging handoff — NOT RUN

After separately approved deployment, record environment URL, deployed SHA, role, Malaysia timestamp, steps, observed versus expected, and redacted screenshots/API evidence for each case. Do not reuse an older deployment's PASS.

1. As Main Admin, open Import from Zoom. Verify Account 1 shows only the owner's meetings, Account 3 only user 03, Account 4 only new user 02, and Account 2 only standalone user 02. Verify a user 03 meeting does not also appear under Accounts 1 or 4.
2. Repeat preview as an authorized Teacher; verify normal permission and linked-Class redaction behavior.
3. With separate authorization for staging saves, import one approved meeting per account. Compare actual Zoom `host_id`, Meeting ID and selected account with the saved Class mapping and every imported Weekly Slot. No new Zoom meeting should be created.
4. Submit a stale/forged import with another host's meeting using a selected provider key. Expect rejection, no new Class/mapping/slot and no Zoom write.
5. Verify Class Detail, Zoom Schedule and Timetable refresh and display the saved account; if Calendar sync is enabled, verify its existing owner remains unchanged.
6. Compare existing Class/Meeting mappings, Attendance and Lesson Notes before/after. Existing misrouted Classes must remain untouched and need a separately authorized recovery.

Current staging/provider status: **NOT RUN**. No deployment, migration or live provider/database mutation is authorized by this source fix.
