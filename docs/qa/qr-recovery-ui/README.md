# QR name picker and Deleted Data disclosure evidence

Base: `e891ca1a088a0cb707f8c9d548fe2977e701e46c`, freshly fetched origin/main. Branch: `feature/qr-name-picker-recovery-collapse`. Preflight working tree was clean. Reviewed merged #210 (name-selection QR API), #212 (Class restore feedback), #214/#215 and open PRs; no duplicate implementation was identified.

The supplied screenshots are references only for QR name selection. Recovery layout was derived from the actual Main Admin → Recovery Center → Deleted Data source and its existing Archived Classes disclosure style; no Recovery screenshot was supplied or inferred.

## Implementation

- QR retains its existing BrightPath/Class/subject/date/time/success layout. A compact **Select your name** trigger opens the existing Sheet component with name search, native single-choice rows, a clear 44px Close button, focus trapping and Escape/focus return. Search operates on each roster entry's original position, so equal names remain separate options. Selecting or reselecting by mouse/Space/Enter closes the Sheet; no UUID or Student Number is shown.
- Only the API's existing current active-enrolment name list is used. The server intentionally returns names without IDs: local option positions are UI keys only. POST remains `{token, englishFullName}`. The existing ambiguous-name / school-and-level / teacher-help rule remains authoritative; selecting one equal-name UI row does **not** bypass server ambiguity, and the verified 409 path remains an error, never false success. No new login or identity-disambiguation flow was introduced.
- Confirm Attendance remains separate, disabled until selection and while busy. Selected state supplies the name, so an empty/programmatic submit cannot bypass choice. The existing synchronous submission lock, loading/error and authoritative success/already-recorded feedback remain.
- Sheet size/bottom offset follows visualViewport height/offset/resize/scroll, with safe-area padding and a separately scrolling list. Search stays above the keyboard viewport; closing/selecting returns focus to the trigger and blurs search before confirmation. Very long words wrap without widening the sheet/page. Viewport listeners are removed when closed.
- Deleted Classes and Deleted Students each start expanded. Their heading buttons retain label/count/arrow while hiding only their own associated record region. `aria-expanded`, `aria-controls`, labelled regions, visible focus and native Enter/Space are supplied. View Snapshot/Restore are siblings outside the heading buttons. The original card content, empty/error handling, asynchronous read and restore callbacks, 90-day metadata and Deleted/System tabs remain. Existing collapse state survives tab switching.
- `app/api/qr/route.ts`, `app/api/recovery/route.ts`, shared Sheet, schema/model/dependencies, Archived Classes, provider code and unrelated product features have **no diff**. The Archived Classes line and recovery load/restore callbacks were compared byte-for-byte to base.

## Validation

Environment: Node 24.19; local SQLite / project fixture helpers and actual React components in Chromium. QR browser requests execute the real QR SQL/API handlers with fixture token hash/lesson-time helpers. Home uses an authenticated local Main Admin fixture; Recovery reads/Restore are mock DTOs/actions. Non-loopback browser requests are blocked and provider endpoints are local mocks. No real QR check-in, deletion, restore, migration or provider operation.

- Final focused tests: **17 passed**, 0 failed/skipped. Covers active-enrolment-only QR names, closed/expired/invalid sessions, duplicate/concurrent check-in, preserved Teacher correction and QR provenance, same-name ambiguity, selected-name POST, search/duplicates, visualViewport cleanup, independent disclosure/count/regions, empty/error/load, original View/Restore callbacks and Main Admin/Teacher View authorization rejection using the unchanged Recovery API.
- Full `npm test`: **1227 passed**, 0 failed/skipped (69.86s test phase), including verified production build. Independent build passed.
- Lint: 0 errors, 2 inherited unused-variable warnings (`editAttendance`, `selectedMeetings`). Diff whitespace and conflict-marker checks pass before commit.
- Actual QR mobile 390×844: 3 and 63 names both have **844px document height** while collapsed; the 63-row list scrolls inside the panel. Search/empty state, two equal names, selected display, long unbroken name wrapping, Space/Enter/Escape/focus return and clear close control were checked. Only one success POST is sent despite repeat-click attempts during delayed processing; existing success and ambiguous-name failure appear correctly. Empty roster disables selection/confirmation.
- Simulated overlay keyboard: visualViewport 340px with layout viewport 844px; search and scrollable choices fit above the keyboard. This is **not physical keyboard QA**.
- Actual Home/Main Admin Recovery at desktop1440×1000 and mobile390×844: both default expanded; header/count/arrow/regions respond independently to click/Enter/Space; snapshot modal, mock Restore/loading/disabled-restored state, System/Deleted tab switch, empty and failed-read states work. Mobile page has no horizontal overflow. Mock Restore posts are explicitly labelled in raw evidence.

## Evidence and changed files

[Raw browser evidence](evidence/evidence.json)

Product changes:

- `app/qr/page.tsx`
- `components/qr-student-name-picker.tsx`
- `app/page.tsx` (RecoveryCenter section only)

Verification changes:

- `tests/qr-names-runtime.test.mjs`
- `tests/qr-recovery-controls-runtime.test.mjs`
- `scripts/verify-qr-recovery-browser.mjs`
- This report and screenshots.

Actual implementation screenshots:

- [qr-3-collapsed](evidence/qr-3-collapsed.png)
- [qr-3-empty-search](evidence/qr-3-empty-search.png)
- [qr-3-panel](evidence/qr-3-panel.png)
- [qr-3-selected](evidence/qr-3-selected.png)
- [qr-63-collapsed](evidence/qr-63-collapsed.png)
- [qr-63-empty-search](evidence/qr-63-empty-search.png)
- [qr-63-panel](evidence/qr-63-panel.png)
- [qr-63-selected](evidence/qr-63-selected.png)
- [qr-ambiguous-name-error](evidence/qr-ambiguous-name-error.png)
- [qr-empty-roster](evidence/qr-empty-roster.png)
- [qr-keyboard-viewport](evidence/qr-keyboard-viewport.png)
- [qr-long-name-selected](evidence/qr-long-name-selected.png)
- [qr-success](evidence/qr-success.png)
- [recovery-class-collapsed](evidence/recovery-class-collapsed.png)
- [recovery-desktop-expanded](evidence/recovery-desktop-expanded.png)
- [recovery-empty](evidence/recovery-empty.png)
- [recovery-error](evidence/recovery-error.png)
- [recovery-mobile-class-collapsed](evidence/recovery-mobile-class-collapsed.png)
- [recovery-mobile-expanded](evidence/recovery-mobile-expanded.png)
- [recovery-snapshot](evidence/recovery-snapshot.png)

## Stage boundary

Source implemented and locally verified; PR/CI are recorded separately in GitHub/Notion. No agent merge/deploy or real Student/recovery/provider actions. Local mocks and CI are not staging QA.

Not verified: staging login/runtime, live QR/session/token flows, real Recovery restoration, real iOS/Android browsers or soft keyboards, physical-device assistive technology. Existing server behavior is regression-tested locally and deliberately unchanged.

Reproduce with the locked dependencies, a compatible sqlite3 CLI and `/usr/bin/chromium`:

```sh
npm run lint
npm test
npm run build
node scripts/verify-qr-recovery-browser.mjs
```

Use `QA_OUTPUT_DIR` to choose a local evidence directory. The browser script runs the real Home/QR components with local test data; it is not a standalone product page.
