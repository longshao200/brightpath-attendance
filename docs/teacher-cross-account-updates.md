# Teacher cross-account updates — repair evidence

Base: `dfaa289766c5d57aa5d699644ab2ec3ed4f69072` (successfully fetched `origin/main`). Branch: `repair/teacher-cross-account-updates`.

Student batch #1 is merged in [PR #207](https://github.com/longshao200/brightpath-attendance/pull/207), head `4799837fbd9ccda5226bc11e111d60e89cef24fb`. Its implementation and 90-day recovery protection remain intact. This branch starts at its merge commit; no Student deletion or Teacher deletion rule changed. The original real 62-Student operation's outcome remains unverified, and was not retried.

Latest Notion [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8) was fetched, including the 9 Oct FIXED/TEAM collaboration overrides. Merged fixes #198 (refresh coalescing), #196/#194 (shared membership/Enrol), #181 (Finalize) and #207 were reviewed. Current main was fetched again before preparing this repair.

## Confirmed source/runtime causes

- Home had same-browser `storage` events and focus refresh, without any cross-device or isolated-account notification channel.
- Live Attendance and Zoom Schedule relied on 5-second polling. Navigation/F5 rebuilt projections, explaining delayed visibility.
- An already-open Live/History/Zoom drawer retained a selected row independently of refreshed lists. Remote Finalize could leave the displayed session/QR stale.
- Live Note's dirty flag never cleared after a successful draft save. Later peer Notes could stay hidden; uncontrolled concurrent saves could replace newer text.

These were reproduced with real local API/database writes and isolated Chromium contexts. They establish the implementation causes, not staging network/provider performance.

## Minimal notification path

`acknowledged database commit → private account Durable Object → revision/scopes WebSocket message → permission-checked authority reads → fenced React projections`

The request-scoped database observer uses AsyncLocalStorage. It observes successful model writes/batches only, unwraps statements before the existing PostgreSQL transactional batch, and does not change SQL/transactions/results. Read-only requests, failed batches and zero-change writes do not emit. Notification work is attached to Worker `waitUntil` immediately after commit, before a slow provider tail; existing mutation response/provider/lifecycle rules remain authoritative. A successful-response fallback covers a write path that supplies no observed commit.

Recipients are active Main Admin accounts and the saved Class owner/team, before and after a membership change, plus the actor and validated proposed members for a newly created Class. An old member receives a generic invalidation so the next permission-checked read removes stale Class data. Global Student mutations use the existing global Student access contract. There is no client-selected room or Class subscription parameter.

Messages contain only an opaque persisted epoch, revision, `app`/`attendance`/`zoom` scopes and commit time. A request's opaque mutation UUID appears only on the actor's private channel, suppressing that browser's own echo. No roster, Class/session/Student IDs, Notes, QR token, meeting links, credentials or account identifiers are broadcast.

`/api/updates` requires a same-origin WebSocket upgrade and current `requireUser` authentication. Each connection has a 60-second lease; it renews at 55 seconds and reauthenticates. The Durable Object uses SQLite cursor persistence, hibernatable WebSockets and expiry alarms. Expired leases also fail on send. No external broker or database trigger is required.

## Reading and UI behavior

- One browser channel serves mounted Home/Live/Zoom consumers. Duplicate revisions are ignored; gaps, real reconnection, focus and foreground reconcile current authority. Healthy lease renewal with an unchanged cursor avoids an extra bootstrap.
- A visible-tab 30-second safety reconcile covers missing notifications. Retry/backoff cannot postpone that timer. Hidden tabs stop socket/healing/read activity and catch up on return.
- Notifications coalesce for 20 ms. Reads serialize, stale reads abort, and their scopes are retained when a narrower event supersedes them. New evidence bypasses a failed-read backoff. Mutation requests are never retried by the notification layer.
- Class/Enrol/schedule changes use the existing authority bootstrap for all Home views. Manual marks and Note saves use a read-only, permission-scoped summary endpoint for already-known sessions (max 64 IDs per request), plus the existing Live roster read. This is not an every-second whole-site download.
- Live retains the existing 5-second targeted QR check-in safety poll; recent successful roster reads suppress redundant polling. No QR handler/product rule changes. CLOSED/unavailable sessions stop OPEN polling.
- Selected Live/History/Zoom drawer rows reconcile as well as lists. Finalize updates exact occurrence/session identity, reports/history projections, CLOSED/View History and QR availability. FIXED scheduled Teacher and same-date sibling slots are retained.
- Note saves serialize and compare against the last saved base. Clean editors accept peer Notes; dirty editors preserve input and show explicit conflict review. Finalize uses the saved Note without overwriting it with stale local text. Existing callers retain the legacy optional-field contract.
- Class/booking form state is not reset by authority refresh; stable component/session keys are retained. A passive Zoom Schedule refresh uses its existing targeted read endpoint and preserves open booking drafts.

## Configuration, cost and deployment dependencies

- Added Worker export `TeacherUpdates`, binding `TEACHER_UPDATES`, and Durable Object migration tag `teacher-updates-v1` with `new_sqlite_classes` in `wrangler.staging.jsonc` and the local Vite binding config.
- This is a new SQLite Durable Object namespace. A future separately authorized deployment must apply that namespace migration/export/binding together. No SQLite/PostgreSQL application migration or journal changes are needed. No real namespace or migration was created/applied during this task.
- Without the binding, `/api/updates` returns 503; authority APIs remain usable with safety refresh/polling. The 1-second acceptance target requires the deployed binding and working WebSocket access.
- Cost categories: Workers authentication/read requests, approximately one authenticated upgrade per visible device per 55 seconds, DO invocations per affected account/commit, one tiny SQLite cursor update per publication, and cursor storage. Idle sockets hibernate. No third-party pub/sub subscription is added; exact charges depend on account plan and traffic. Review current Cloudflare plan/pricing before deployment; live pricing documentation was unavailable through the environment proxy, so no dollar estimate is asserted.
- Logs record publication counts/duration and authority-read timing, without business payloads or credentials. Browser/server commit clocks must be compared carefully on different machines.

## Automated validation

Actual SQLite and PGlite/PostgreSQL routes cover FIXED/TEAM A/B sessions, one OPEN occurrence, manual corrections, Note compare/save conflicts, canonical saved Note at Finalize, CLOSED records, old QR HTTP 410, read-only scopes and revoked/outsider access. Class creation, Extra/Replacement, shared membership changes and old-member invalidation are exercised. Failed transactional writes roll back and do not notify; isolated async request contexts cannot publish under another actor.

Native workerd integration exercises the actual outer Worker upgrade/commit wrapper with real auth sessions and the actual Durable Object: auth/cross-origin denial, ignored room spoofing, account isolation, persisted reconnect cursor, actor-only echo UUID, read-only channel and lease expiry. Client/actual Live handler tests cover dedupe, reconnect/foreground, missing notifications, stale read cancellation/scope retention, read backoff, older mutation-response rejection, serialized draft saves and read-only remote Finalize. Existing related Zoom/provider tests run in the complete suite.

Final complete suite: **1120/1120 passed**, no skipped/cancelled tests; verified Worker build passed as part of `npm test`. Final lint: **0 errors, 5 inherited warnings**. Working-tree/range diff checks and conflict-marker scan passed. Native workerd, SQLite/PostgreSQL route tests, actual Live handler tests and the 18-sample isolated-browser run passed. GitHub validation-only CI is reported on the Draft PR separately.

Additional advisory typecheck: the fetched base has 50 diagnostics; this branch has 32 remaining diagnostics at the same existing application/provider/example sites, with no new diagnostic groups after normalizing union order. The required build uses the repository's existing build contract; this is not a claim that the repository-wide typecheck is clean.

## Local browser performance (not staging)

Synthetic accounts use the requested display names/usernames A = CHONG JUN WEI (`junwei`), B = NG CHUN KIAT (`ngck`), with random in-memory test sessions. They are not the real staging accounts. Two Playwright contexts share neither cookies nor storage. The runner performs actual API writes, actual Home/Live React reads/rendering, actual SQL transactions and native workerd Durable Object WebSockets over a loopback adapter. Calendar/Zoom providers are substituted; outbound browser traffic is blocked. Zoom Schedule's runner endpoint is an empty local fixture, so these timings do not validate real Zoom provider/schedule performance.

Commit time is recorded at database acknowledgement. A requestAnimationFrame DOM predicate (initially false) records the other account's matching content after its authoritative read and a subsequent animation frame. This excludes Playwright polling/tool return delay. API timing includes JSON-body reading; render timing starts after the final observed read. Concurrent read durations can overlap and should not be summed as sequential phases. No fixed sleep is counted as content visibility.

Cancel follows the existing Timetable contract: its card disappears, then returns on Restore. Live marks are asserted against the status cell, not action-button text. Note conflicts retain typed text; both accounts show CLOSED/View History after Finalize, and the old QR returns HTTP 410. Each operation below was sampled A→B, B→A, A→B across FIXED/TEAM fixtures.

| Operation | Each commit→visible sample (ms, run order) | Median | Max |
| --- | --- | --- | --- |
| Edit slot | 127, 80, 85 | 85 | 127 |
| Enrol | 69, 68, 70 | 69 | 70 |
| Cancel | 69, 76, 69 | 69 | 76 |
| Manual attendance | 60, 65, 60 | 60 | 65 |
| Note | 69, 55, 73 | 69 | 73 |
| Finalize | 70, 69, 66 | 69 | 70 |

| Operation/direction | Commit→visible | Notification | API read | After last read→render | Tool wait after visible |
| --- | --- | --- | --- | --- | --- |
| Edit slot A→B | 127 | 50 | 33 | 24 | 5 |
| Edit slot B→A | 80 | 18 | 20 | 22 | 3 |
| Edit slot A→B | 85 | 14 | 18 | 32 | 2 |
| Enrol A→B | 69 | 11 | 16 | 21 | 1 |
| Enrol B→A | 68 | 10 | 19 | 19 | 1 |
| Enrol A→B | 70 | 10 | 10 | 29 | 2 |
| Cancel A→B | 69 | 8 | 16 | 25 | 2 |
| Cancel B→A | 76 | 8 | 16 | 32 | 1 |
| Cancel A→B | 69 | 14 | 16 | 18 | 4 |
| Manual attendance A→B | 60 | 8 | 10 | 22 | 2 |
| Note A→B | 69 | 12 | 8 | 29 | 1 |
| Finalize A→B | 70 | 11 | 19 | 19 | 2 |
| Manual attendance B→A | 65 | 10 | 13 | 22 | 2 |
| Note B→A | 55 | 7 | 9 | 19 | 1 |
| Finalize B→A | 69 | 7 | 17 | 25 | 1 |
| Manual attendance A→B | 60 | 9 | 11 | 20 | 1 |
| Note A→B | 73 | 5 | 19 | 28 | 1 |
| Finalize A→B | 66 | 6 | 19 | 21 | 3 |

Machine-readable values: [teacher-cross-account-performance.json](teacher-cross-account-performance.json). These are local loopback synthetic measurements and do not establish staging's 1-second acceptance.

Reproduce locally: `npm ci`, install a Playwright Chromium browser (`npx playwright install chromium`) or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an existing local Chromium, then `npm run test:teacher-updates:browser`. The runner binds only loopback, seeds independent memory databases, blocks outbound browser requests and never consumes staging credentials.

## BLOCKED / manual staging acceptance

No safe staging login/session was supplied, and this repair has not been deployed. Real A/B cross-device latency, Cloudflare WebSocket delivery, deployed Hyperdrive read latency, background-tab lifecycle and notification gaps are **BLOCKED** pending safe approved QA sessions and a separately authorized deployment. Do not use the synthetic results as staging performance evidence.

On that version, QA must verify A→B and B→A on FIXED/TEAM for Create/Edit Class, every slot field/add/remove, Enrol/remove, Extra/Replacement, Cancel/Restore, Start/Continue, marks, Note and Finalize. Inspect Class Detail, Dashboard, My Classes, Timetable, Students, Live, History, Reports and relevant Zoom Schedule; both teachers must share one OPEN session, become CLOSED/View History and reject old QR. Repeat representative operations at least three times and record commit/notification/API/render/tool timestamps, every value, median and maximum. Also verify hidden-tab foreground, disconnect/reconnect, missing events, permission revocation, draft preservation and resource/cost behavior with real network latency. Use approved independent QA data; no real Zoom/Calendar actions are authorized by this repair.

No merge, deployment, real application/namespace migration, real Student/Teacher deletion, live provider operation or real business-data mutation was performed.
