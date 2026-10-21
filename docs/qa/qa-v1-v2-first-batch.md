# QA V1/V2 first batch — source evidence and staging handoff

Date: 2026-10-22 (Malaysia). Base: `c617f8340f3fbd79b9ccdf6f9465f1968450b599` (fetched `origin/main`). Branch: `fix/qa-v1-v2-first-batch`.

Scope: #275 / QA-V1R-02, #276 / QA-V1R-08, #277 / QA-V2R-03, #278 / QA-V2R-08. Read AGENTS, repository impact map, all four GitHub issues and current Notion Requirements, Decisions, QA Evidence and coverage map. Existing user screenshots establish the pre-fix requirements; blanket pre-fix staging QA was not repeated.

## Root causes and repairs

- **#275:** The page decremented a counter only while `sent` and explicitly cleared it on Another Option. The API returned a fresh 30 seconds even for a throttled request. The API now issues a neutral per-browser/per-normalized-email deadline cookie, shared across all recovery purposes, and answers a read-only `cooldown` action with remaining milliseconds. The client reconciles before sending, uses a monotonic deadline between server checks, retains the entered email across options, and optionally restores it from session storage on reload/navigation. The cookie is HttpOnly, Secure, SameSite=Strict and short-lived; responses are not cached. It carries UX cooldown state, not account identity or authorization. Clearing/blocking cookies cannot bypass the unchanged account-bound database throttle in `lib/account-recovery.ts`. Known/unknown emails get the same observable cooldown contract; account-specific token ages are deliberately not exposed. The neutral deadline starts before waiting for email delivery. Delivery/provider logic and generic messaging are unchanged.
- **#276:** Traced ordinary `ScheduleLessonDialog`, `CancelLessonDialog`, their `app/page.tsx` handoff and the Zoom entry path. The actual reset is `ZoomSchedule.chooseReplacementSource`: it explicitly clears Teacher/Calendar and spreads `zoomReplacementContext(source)` whose default notes are empty. Preserve independent form choices and selected booking account while replacing exact original source/slot/account/meeting metadata. Class changes still clear Teacher/Calendar because membership is a dependency. Ordinary selectors already preserve independent values; add a synchronous submission lock there, retaining the Zoom form's existing lock and booking identity. No provider or lifecycle changes.
- **#277:** The filename template was Class-first. Reorder only the filename segments to `YYYY-MM-DD_HHMM-HHMM_Class.png`; retain Unicode sanitization and collision suffixes. PNG labels, URLs, QR encoding, ZIP contents and eligibility/expiry rules are unchanged.
- **#278:** Timetable tiles were buttons with a navigation callback. Render semantic noninteractive articles with the same content renderer, classes, geometry, title and capture attributes; omit activation/focus styling. Other pages' actions remain intact. Existing display regressions now select article tiles and keep all their content/geometry assertions.

Direct consumers: Recovery page/API; ordinary and Zoom scheduling forms; PNG/ZIP exports; Main Admin/Teacher Timetable and PDF capture. Conditional integration regressions: Calendar choices, exact Replacement linkage/Zoom account + meeting identity, cancellation/restore and Substitute projection. No schema, migration, historical Attendance/Notes, Class V2/Weekly Slot, archive/removal, import reuse or provider changes.

## Changed files

Implementation: `app/account-recovery/page.tsx`, `app/api/auth/account-recovery/route.ts`, `lib/recovery-cooldown.ts`, `app/page.tsx`, `components/zoom-schedule.tsx`, `lib/qr-image-export.ts`, `components/teacher-timetable.tsx`.

Tests: `tests/qa-first-batch.test.mjs`, `tests/teacher-account-recovery.test.mjs`, `tests/zoom-replacement-components-runtime.test.mjs`, `tests/cancelled-lesson-display.test.mjs`, `tests/cancelled-replacement-display.test.mjs`, `tests/timetable-substitute-rendering.test.mjs`. Handoff: this document.

## Automated/local evidence

- Focused: `node --test tests/qa-first-batch.test.mjs tests/zoom-replacement-components-runtime.test.mjs tests/teacher-account-recovery.test.mjs tests/qr-download-selection.test.mjs tests/teacher-timetable.test.mjs tests/extra-replacement-calendar-preference.test.mjs tests/zoom-replacement-source-selection.test.mjs tests/cancelled-lesson-display.test.mjs tests/cancelled-replacement-display.test.mjs tests/timetable-substitute-rendering.test.mjs` — PASS (10 test files). New cases execute real page/route/component handlers and PNG/ZIP builders with isolated dependencies; they do not call real providers.
- `npm run build` — PASS, including a final build after the submission guard.
- `npm run lint` — PASS, zero errors/two existing unused-variable warnings.
- Supplemental `npx tsc --noEmit --incremental false` — FAIL: 39 existing diagnostics. Exact detached base produced identical diagnostic content before the four-line ordinary-form guard shifted later page line numbers; no new diagnostic types/files. Not a typecheck PASS.
- Local Chromium `tests/support/timetable-browser-qa.mjs` — PASS: Malaysia Today/week/date rollover and PDF generation for normal/wide/dense/short layouts. This proves generation, not a visual review of every generated PDF.
- Final complete-source `npm test`: FAIL, 2,107 passed / 7 failed (2,114 total). All seven failures reproduce individually on the exact detached base and task branch: `tests/zoom-lifecycle-v3.test.mjs` Regular Edit projection assertions (SQLite/Postgres, line 39), repeated same-account Replacement projection (line 78), and Teacher PENDING → approval → cancel projection (four SQLite/Postgres × V3 variants, line 349). These are existing missing/empty projected-item failures, outside the changed form code. Do not mark full tests PASS. The final run includes the new ordinary-form submission regression.
- `git diff --check` and staged diff check — PASS. Repository-wide tracked/untracked conflict-marker scan — PASS. Complete diff reviewed; no migrations or unrelated provider/refactor changes.
- Final typecheck comparison after the ordinary-form guard: 39 diagnostics on both base and branch; identical text after normalizing shifted line numbers.

Environment repair: initial dependency tree lacked QR packages; `npm run install:ci` completed using the lockfile. The first full run encountered missing SQLite CLI and sandbox socket restrictions. A real Debian SQLite 3.40.1 CLI and matching library were extracted under `/tmp` (no system or repository dependency edits); the final full run uses that temporary PATH/library and permitted network/socket execution. Earlier failed/interrupted checks are superseded only by completed reruns.

## Remaining staging QA (NOT RUN)

After separate deployment approval, ChatGPT Work must record deployed SHA, role, Malaysia timestamp, steps, observed/expected and screenshots/download evidence. Applicable families: AUTH/TCH; LES/CAL/ZM/QR; TIM-01; RF-01/RF-04; protect HIS-03 and related history/permission cases. These identifiers are acceptance cases, not staging PASS claims.

1. **Recovery:** start a request, leave via Another Option, switch each purpose, reopen/re-enter and refresh within 30 seconds. Check actual remaining time without extension or premature send, then resend after expiry. Repeat with a second email and an unknown email; no account-existence disclosure. Check browser clock changes/backgrounding. Cookie/storage-disabled behavior still relies on account-level throttling. Missing delivery remains a separate investigation; generic success is not delivery confirmation.
2. **Replacement:** Main Admin and Teacher, Zoom and non-Zoom: independently choose Teacher/date/start/end/reason/Calendar, switch Extra → Replacement and choose/change the original Regular. Preserve valid choices, exact source link/Weekly Slot/provider identity and role restrictions; changing Class must invalidate incompatible Teacher choices. Rapid double submission must create one request/lesson. Include Cancel → Replacement handoff, Substitute and Extra/Cancel exact-occurrence regressions. Any real Zoom/Calendar verification requires its own authorized staging activity.
3. **QR:** single PNG and multi-PNG ZIP, readable Chinese names, colliding Class/time rows and `23:30–00:30` overnight. Verify the filename order, content/QR scan, eligibility and expiry.
4. **Timetable:** both roles, overlap/mobile layouts, all type/status/platform/Substitute labels/colors; card click, Enter and Space cannot navigate or open QR. Verify keyboard reading and PDF appearance, and confirm Dashboard/Class Detail navigation still works.

No merge, staging deployment, production change, migration or real provider mutation was performed. Next gate: Draft PR review/CI, followed by separately authorized staging deployment and real QA.
