# Historical removal notification dismissal

Base after successful fetch: `090de69450c041618a4ee3525d09c6fbc38c6794`. Branch: `ui/dismiss-historical-removal-notice`.

Adds a small top-right × button with title/accessible label **Dismiss notification**, preserving the yellow notice and visible **Check result** action. No confirmation or request is triggered.

Presentation markers live only in `brightpath:historical-removal-dismissal-v1`, keyed by authenticated account and exact operation ID in this browser's localStorage. They are independent of removal journals/receipts and survive remount, refresh and logout/login; the existing logout handler does not clear these preferences. One operation cannot suppress another or a new operation's warning.

Markers match the displayed per-Student outcomes and supersession receipt. Repeated polling, timing, reason or ordering changes do not reopen the same outcome. A later authoritative SUCCESS/FAILED/SUPERSEDED outcome or changed supersession receipt makes the notice visible again. Dismissal never changes those outcomes. Grouped notices record only their represented operation IDs; adding an undisclosed operation makes the notice visible.

Validation (Node24.19.0, synthetic/local only):

- Focused **36/36 PASS**, zero failed/cancelled/skipped: pure preference logic, actual TSX close/check handlers, remount/login simulation, account/operation isolation, new warnings, changed authoritative outcomes and preserved journals.
- Isolated SQLite/PGlite tests compare Student, receipt, Recovery and audit records before/after dismissal; no transaction or deletion request is triggered by dismissal.
- `npm test`: verified build **PASS**, full **1369/1369 PASS**, zero failed/cancelled/skipped.
- Lint: **0 errors / 2 existing warnings**; `git diff --check` **PASS**.

No server/verification logic, permissions, Recovery retention, database schema or deployment changes. No real Student operation, migration, deploy or merge. Staging/browser/device QA is not claimed; component tests simulate persistence/account lifecycle. If browser storage is unavailable, the mounted view still dismisses immediately, but persistent preferences require available browser storage.
