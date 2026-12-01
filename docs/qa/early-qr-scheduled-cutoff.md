# Early QR activation cutoff repair

Baseline main: `ddbcdee54036d564a09739c788d5b58c72efb3e8`.
Branch: `repair/early-qr-scheduled-cutoff`.

The live Current Requirements entry dated 2026-12-01 confirms that early
activation changes only the opening time. It supersedes the activation-relative
deadline described in `download-qr-future-start/README.md`. A 6:30 PM scheduled
cutoff remains 6:30 PM after activation at 5:00, 5:15 or 5:30 PM.

`startDownloadQr` now takes its cutoff from the shared `qrWindow` for early and
normal starts. Inspection of `lesson-qr-window.ts` confirmed that its scheduled
end +15 cap, saved activation bounds and independent first-success expiry need
no change. Existing persisted deadlines are retained; there is no backfill or
migration. QR Expiry Duration, manual Close Session, five-minute ALL MARKED grace,
and automatic expiry finalization retain their existing policies.

Direct impact: Download QR Start, public scan availability, session expiry,
cron finalization, Dashboard/Class Detail projections. Conditional consumers:
History, Reports and teacher refresh use the same attendance/session identities.
No permission, historical data, lesson/slot identity, Zoom mapping or Google
Calendar code changes. No external provider operation is required for this fix.
QA coverage: QR-01–06, HIS-01/03/04, RPT-03, RF-01/04.

Regression coverage uses actual route/database fixtures on SQLite and PostgreSQL:
early and normal activation, repeated/concurrent starts, credential rotation,
future sessions, No Limit, timed first-success expiry, exact millisecond cutoff,
zero-scan finalization and unchanged ALL MARKED grace. Shared-window checks retain
saved earlier deadlines and enforce the scheduled hard cap. See
`tests/qr-activation-cutoff.test.mjs`, `tests/qr-future-start.test.mjs` and
`tests/attendance-all-marked-grace.test.mjs`.

## Local validation

- CI follow-up: run `46616686071` failed at inventory verification before lint,
  build or business tests because the new cutoff file was omitted from both CI
  manifests. Registered it once in shard 0 with measured 13/13 expected passes,
  zero skips and 19,598.8903 ms on Windows Node 24 at `c9477c8`. No existing
  assignment, expected count, skip identity, assertion or gate was changed.
  Inventory verification now covers 274 files; all 16 CI contract tests pass.
  This is an incremental registration, not a claimed full Linux rebalance.
- Focused six-file suite: 77 passed, zero failures/skips. The final future-session
  projection additionally verifies immediate manual closure before its scheduled
  cutoff rather than relying on the superseded activation-relative finalization.
- Separate `npm run build`: PASS. `git diff --check` and conflict-marker scan:
  PASS, zero markers. No migrations or provider code are in the diff.
- Full `npm test`: NOT GREEN, 2,787 passed / 7 failed / 1 skipped (2,795 total).
  The run includes a successful build. Five failures were reproduced against
  an untouched archive of baseline main: missing SQLite CLI
  (`class-model-v2-foundation`), Chinese PDF text extraction
  (`report-design-runtime`), Windows migration-runner exit code
  (`staging-migration-runner`), and Windows Vite URL paths
  (`zoom-import-create-class-review`, `zoom-scheduling-board`).
  One new fixture assertion from that run compared a SQLite null-prototype row
  with a plain object; corrected and all 13 new cutoff tests subsequently passed,
  followed by the 77-test focused suite. The remaining failure was a Windows
  watcher EBUSY error while a local tools archive was downloading. No full-suite
  PASS is claimed. Logs and baseline reproduction are under ignored
  `outputs/qr-repair/` locally.
- The watcher-affected `ui-components` file rerun passed all four tests once
  downloads stopped.
- Initial shell attempts were blocked by PowerShell's npm.ps1 policy and missing
  Bash on PATH. Validation used npm.cmd and the installed Git Bash. The build/full
  command needed sandbox elevation for Git Bash filesystem access.

Source is ready for Draft PR review; CI must be checked separately. Staging and
real provider checks are NOT RUN. No merge, deployment, remote migration or
production release was performed. Next gate: review and CI, then separately
authorized staging deployment and exact-SHA QA.

## Staging handoff — NOT RUN

After review/CI and separately authorized deployment, ChatGPT Work should record
environment, deployed SHA, role, MYT timestamp, steps, expected/observed results
and evidence. With an eligible exact occurrence and authorized Teacher/Main Admin:

1. Start QR at 5:00, 5:15 or 5:30 PM for an occurrence ending at 6:15 PM. Confirm
   immediate activation and the unchanged 6:30 PM cutoff. Repeat Start and verify
   the same session, activation and deadline; no marks merely from activation.
2. With No Limit and Pending students, verify acceptance immediately before
   6:30 PM, rejection at 6:30 PM, and eventual automatic finalization once.
3. With a timed expiry, make one valid scan and verify the original first-success
   countdown wins when earlier than 6:30 PM. Repeated Start must not reset it.
4. Verify normal activation, manual Close Session, five-minute ALL MARKED grace,
   denied unrelated Teacher, exact Substitute, Replacement/Extra identities,
   cross-view refresh and existing History/Notes. Inspect overnight boundaries.

No deployment or real staging/provider QA is authorized by this repair.
