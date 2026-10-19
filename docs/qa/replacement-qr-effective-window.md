# Replacement QR stale pre-start response

## Evidence and scope

Baseline main and task base: `5dac390b047c46b01040d888e4ce519989fe62f4`.
Live GitHub main checked through the connector and subsequently `git fetch origin`.
Task branch: `fix/replacement-qr-effective-window`.

Read-only evidence collected 20 October 2026, approximately 02:40–03:00 MYT:

- Staging deployment workflow [39272060192](https://github.com/longshao200/brightpath-attendance/actions/runs/39272060192) succeeded for this SHA. Its deploy log identifies Worker version `75452484-51d2-4fd5-a543-56dc0eee9766`, matching Cloudflare's active 100% deployment, created 19 October 22:57:45 MYT. Worker version annotations alone do not contain a Git SHA; the workflow log supplies the association.
- Real `brightpath-staging` database (`xuudylagbzxigkovxdpd`): Replacement `e333172b-976f-4dc6-9fbd-d0ef13d162f5` is ACTIVE, date `2026-10-20`, TIME `02:30:00`–`04:30:00`. Its exact source is Regular `regular:c9448828-8660-4254-bfa2-920a1d9b5e89:aeb98339-00b9-4c80-b241-4de9f35d9e8e:2026-10-27`, REPLACED, date `2026-10-27`, TIME `02:00:00`–`04:30:00`.
- The credential is keyed by that Regular, targets the Replacement, has matching revision 0, revoked 0, no first-check-in/expiry, and no Attendance Session on either linked occurrence. There is exactly one non-cancelled Replacement. Responsible teacher's configured duration is 5 minutes.
- The user's supplied PNG URL uses staging. Its token hash matches this exact credential. No live tokens are retained in repository artifacts.
- Executing the current `qrLessonSql` plus `findQrLesson` occurrence predicate against the real database returns the Replacement's actual date/time, correct identity/active target, valid revision and five-minute policy. It does **not** return 27 October as the effective lesson date.
- Read-only Worker telemetry shows repeated `/qr` page requests around 02:30–02:32 and 02:47–02:48, on the same active version, but no corresponding fresh `/api/qr` GET after 02:26 in the queried 02:00–02:50 window. No 410 invocation was returned. Telemetry is supporting evidence, not a captured browser cache/body or proof of complete log retention.

Live Notion Current Requirements, Decision Log, QA and Change Impact pages were readable. The approved contract explicitly shares Replacement identity while retaining the Replacement's actual schedule, policy, attendance and finalization. Applicable QA: QR-01–06, LES-02/06/07, HIS-01/03; report/dashboard consumers are indirect, unchanged projections. No Zoom/Google provider operation is needed for a cache-policy fix.

## Confirmed reproduction and smallest fix

The real database and source do not support the suspected original-Regular timeline bug. A different failure was reproduced with the **real student page, QR API, PostgreSQL fixture, generated PNG and Chromium HTTP cache**:

1. Download the original Regular PNG and Replacement PNG; both encode the same token.
2. Decode generated PNG pixels with jsQR and navigate to the decoded URL at 02:29:59 MYT.
3. The API returns 410, “This lesson has not started yet”, without Cache-Control.
4. Advance the fixture to 02:31 and reload/rescan. Chromium reuses the cacheable 410 and does not call the API. The original implementation fails waiting for the student check-in form.

This confirms a reproducible cache defect explaining the reported symptom and consistent with the live request pattern. The original failing browser's cache entry/HAR was not independently captured; do not claim the incident's browser cache was directly inspected.

Fix: mark QR GET errors (404/410/500) `Cache-Control: no-store`, matching existing successful GET behavior. The student page fetch uses `cache: 'no-store'` so it also bypasses 410s stored by older deployments. Shared unavailable responses also carry no-store on POST; statuses, messages and validation remain unchanged. No resolver, issuance, schedule, schema, timer, session, permission or provider change.

## Complete flow traced

| Stage | Authoritative behavior and consumer |
| --- | --- |
| Issuance | `authorizedQrLesson` loads the requested effective `li`; `qrIdentityLessonSql` permits only its exact same-class/slot REPLACED Regular with one live Replacement and no source Attendance. `prepareLessonQrIssuance` retains the printed token when safely moving the unused identity and writes active target/revision. Same-target revocation/revision rotation is unchanged. |
| PNG | QR download checks each exact occurrence and exports its actual date/time/type and policy with the shared token URL. `renderQrPng` renders those labels and URL; scanning reads that token, not the printed date. |
| Resolution | `findQrLesson` hashes the token, resolves the Regular to its unique non-cancelled Replacement, selects `li.*` from that occurrence, and safely aligns an unused target if needed. Identity is provenance, not a date source. |
| Date/time | `qrWindow` calls `malaysiaLessonWindow` on effective `li.lesson_date/start_time/end_time`; accepts PostgreSQL HH:mm:ss and D1 HH:mm. MYT start is 20 Oct 02:30 = 19 Oct 18:30 UTC. End+15 cutoff is 20 Oct 04:45 = 19 Oct 20:45 UTC. Overnight support is retained. |
| Scan GET | Validates status/class, target/revision/revocation and actual window, then returns an opaque roster selection scoped to effective occurrence/student. Does not open Attendance or start a timer. Cached rejection previously prevented this fresh validation on rescan. |
| Check-in POST | Repeats authoritative guards under existing transactional locks, enrolment/student/schedule/revision/identity validation. First successful QR commit opens/reuses the Replacement session and stores first-check-in, responsible teacher policy and expiry. Later scans, downloads, retries and Start QR do not reset the timer. |
| Attendance | Session references Replacement, records reference that session, original stays REPLACED. Existing teacher access, Manual Start QR, closed-session History edits, notes and provenance remain unchanged. |
| Auto-Finalize | `finalizeDueQrAttendance` loads effective `qrLessonSql` rows, computes their window and finalizes through shared atomic `finalizeAttendanceStatements`. First-success +5m is 02:36 for 02:31 check-in; without check-in, deadline is actual Replacement end+15 = 04:45. Remaining students become Absent. Original Regular is never finalized or given a new session. Existing Worker cron and update publication are unchanged. |

## Validation

- Before fix: `node scripts/test-replacement-qr-png-browser.mjs` FAILS on the 02:31 rescan; standalone Chromium probe also confirms one API request for repeated/reloaded cacheable 410 responses.
- After fix: browser test covers both source dates 19 and 27 October, including a deliberately seeded **old cached 410**, verifies it is cached, then proves the actual page bypasses it. PNG pixels decode to the reused token; actual API GET/POST, Replacement five-minute timer and Auto-Finalize pass.
- `tests/qr-replacement-timeline.test.mjs`: 8 cases, SQLite and PostgreSQL, before/after source date, first-success timer or no-scan deadline, inert early scans, actual export schedule, duplicate/re-download timer stability, correct session/teacher, Pending→Absent, unchanged QR Present provenance and original Regular, idempotent finalization.
- Existing identity/permission/history/Regular/Extra/timing regression suites retained.
- Initial full-suite attempts exposed an unavailable SQLite CLI and an existing page-test mock that interpreted every fetch options object as a POST. Supplied a real SQLite CLI with its matching library under `/tmp` (no repository dependency change); updated the mock to recognize GET and assert no-store. The final full rerun uses that tool on PATH. The original browser regression's red result was obtained before the production edit.
- Final validation: full `npm test` **2056/2056 PASS**, zero failures/cancellations/skips (317 seconds), with the locally supplied SQLite CLI on PATH. Focused identity/Auto-Finalize/workflow/cross-midnight suites PASS; timeline 8/8 and existing names/UI 8/8 PASS; PNG browser scenarios 2/2 PASS. Independent `npm run build` PASS; lint 0 errors and 2 existing warnings (`app/page.tsx` unused editAttendance and `components/zoom-import.tsx` unused selectedMeetings); staged diff and conflict-marker checks PASS. Latest main still `5dac390` at final fetch. PR/CI status is recorded in the task handoff; staging fix remains NOT DEPLOYED/NOT RUN.

## Staging handoff — NOT RUN after fix

No merge, deployment, migration, live attendance write, provider write or email was performed. Direct HTTP access to staging from this environment was denied by network policy; database, deployment and telemetry reads used their connected tools. Local/CI PASS is not staging PASS.

After separately authorized deployment, record the new deployed SHA/version, role and MYT timestamps. As an authorized teacher, download both linked PNGs, scan before Replacement start, then rescan the same PNG at actual start (also using a browser with a cached old rejection). Confirm fresh roster, first successful eligible student check-in under Replacement, correct teacher countdown, duplicate/no-reset and expiry auto-finalization in History. Repeat for Replacement after its source Regular date, and a no-scan lesson at end+15. Confirm Regular/Extra independence, unrelated original Attendance/Notes, unauthorized teacher rejection, and unchanged Zoom/Calendar resources. Keep real student writes subject to the staging QA authorization.
