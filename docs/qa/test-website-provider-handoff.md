# Independent Test website/provider QA handoff

**Current overall status: BLOCKED.** No application deployment URL/SHA exists for this branch. No real provider operation or browser QA was performed. Use this only after the exact reviewed Test deployment and secret/identity gates in `../test-runtime-provider-implementation.md` pass. Teacher Staging and Production are prohibited targets.

Every row below currently has status **BLOCKED — application quarantine retained / deployment gates incomplete**. Do not reuse earlier source, local test or staging results as a live PASS.

| Scenario / IDs | Role and required observation |
| --- | --- |
| Initial login and logout; AUTH-01/02 | Synthetic TEST ADMIN and Teacher authenticate, revoke session, reject wrong passwords/disabled accounts; no owner DB identity |
| Cross-role and Teacher View; AUTH-02/03/04 | Teacher cannot reach Main Admin actions; Teacher View loses actor-only recovery/OAuth/manual-job authority |
| Student entry; QR-01/02 | Existing student flow is public, lesson-scoped QR identity/check-in. Source has no Student password/account role; do not invent one or conflate it with Teacher login |
| Create/Edit Class; CLS-01–05 | Stable V2 slot IDs, independent Teacher/platform/mappings, future schedule changes leave prior Attendance/Notes unchanged |
| Enrol/remove/archive students; STU-03/04/05 | Stable student identities, same-name distinction, authorized shared pool, exact roster and historical records preserved |
| Attendance start/save/reopen/finalize; QR/HIS/RF | Real UI reflects committed state across Class Detail/Dashboard/History without page reload; server denies stale/unauthorized writes |
| Replacement/Extra/Substitute/Cancel; LES/ZM/TIM | Exact source linkage and occurrence identity; exact Substitute only; no sibling or historical mutation |
| Regular soft Cancel/Restore; LES-05/ZM-05/07 | Provider identity verified according to current regular soft-cancel rule, no invented restore success |
| Class Archive/Restore; CLS-06/REC/ZM-07 | Current approved fresh-provider class-restore rules, all slot mappings verified, archive vs permanent remove distinct |
| Zoom create/edit/cancel/import; ZM-01/02/04/08 | Dedicated Test account+host+meeting+occurrence; no duplicate create/import, source marker/receipt preserved; foreign identity denied before mutation |
| Provider errors and retries; ZM-05/06 | Timeout/auth/5xx not interpreted as missing; unknown creates/deletes reconcile same receipt without blind retry |
| Google OAuth/refresh; CAL-01/02 | Real Test subject/client/calendar, exact callback, actor/session-bound one-use state, expiry/refresh result verified |
| Google event lifecycle; CAL-03/04/05 | Real event ID/time/body exists and updates/cancels exactly once; Test provenance and duplicate count checked at provider; Teacher calendars untouched |
| Email; INV-01/02/04/05 | Approved inbox receives one real message; receipt distinguishes provider acceptance from inbox delivery; unknown recipients/CC/BCC/bulk rejected before network |
| Manual jobs; INF/RF | Real Main Admin actor, same-origin, durable duplicate/concurrent suppression, unconfirmed lock retained; no automatic cron |
| Timetable/Class Detail/peer refresh; TIM-01/RF-01/03/04 | Correct projections after committed actions, exact roles and cross-account identity; measure refresh latency |
| PDF and reports; RPT-02/03/04/HIS-03 | Correct period/identity/attendance counts and readable English/Chinese exports; record actual files/browser parser results |
| Backup/restore; REC-01–04/INF-02 | Explicit disposable Test-only backup QA; wrong bucket/key/source/destination denied. No Teacher objects used as mutation targets |
| Authorization/performance under concurrency | Two synthetic Teachers/admin sessions; row locks/rollback retained, actual request/provider/refresh timings and duplicate count captured |

For every executed scenario record: environment; deployed immutable SHA; authenticated actor and effective role; MYT timestamp; disposable data/operation identity; exact UI steps; expected vs observed behavior; PASS/FAIL/BLOCKED; browser/network/provider evidence; response/provider/refresh timings. Keep tokens, credentials and student PII out of captures.

For a failure, identify the earliest failing layer (browser, route authorization, Test gateway/RLS, Hyperdrive/TLS, provider identity/HTTP, receipt persistence or UI refresh), include a precise reproduction and sanitized error/status, and recommend the smallest repair. A green badge, unit test, CI build or provider acceptance response does not establish real QA/inbox success.
