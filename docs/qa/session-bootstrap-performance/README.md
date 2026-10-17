# Session bootstrap performance repair

Source baseline: `9a2553d3460b4c78267841814c90277f5d89b848` (verified current origin/main). Branch: `repair/session-bootstrap-performance`. Knowledge sources read: application AGENTS.md; `longshao200/brightpath-system-knowledge` AGENTS.md, application protocol and QA impact map; live Notion Current Requirements, Decision Log and Change Impact & Regression QA Coverage. The knowledge snapshot is dated 2026-10-17, based on `3ad1df6`; current application code was traced independently.

## Root cause and chosen path

Home initialized `loading=true` and unconditionally scheduled `load()` on mount. That GET `/api/app?weekStart=...` both identified a cookie session and fetched the authorized application payload. A signed-out visitor waited for the 401 before Login could mount. The user-provided staging observation (974ms request starting about 2.1s after navigation) is consistent with this source path; it is not a before/after staging measurement.

RootLayout now reads only whether the secure HttpOnly session cookie is nonempty, passing a boolean through a client provider. It never serializes the token or an authenticated identity. No cookie means immediate Login and no app request. A present cookie means the original direct app bootstrap; a forged, expired or revoked cookie cannot render Dashboard because the existing server authentication and authorized payload are still required. The provider defaults to the original bootstrap when mounted without RootLayout.

A sequential `/api/auth/me` then `/api/app` would add a network round trip and repeat session validation for returning users. Both endpoints already use the same authoritative `getUser` path, and `/api/app` authenticates before querying application data. Keep the direct app request for possible sessions. `/api/auth/me` remains part of explicit password login to confirm that the newly issued cookie actually works.

Cookie creation remains a fixed 14-day database expiry and Max-Age, HttpOnly, Secure, SameSite=Lax. No rolling expiry, localStorage identity, token exposure, session cache, permission or authentication change. `getUser` still verifies token hash, expiry, account session_version, active account/Teacher and signed exact Teacher View; `requireUser` still returns 401/403. Authenticated app GET also has legacy Teacher activation/assignment maintenance, which remains unchanged.

Sign Out now increments the app data version before clearing protected state. A pending successful app read cannot restore the old identity. Login stays unavailable until the revoke request settles; errors use the existing unavailable/Retry screen, allowing authoritative reconciliation whether revocation failed or only its response was lost. Login version/sequence guards, network-error preservation/Retry and post-login/week refreshes remain intact.

## Impact and regression coverage

Direct: Sign In, session restoration, Dashboard readiness, Sign Out, app refresh race handling. Conditional: Main Admin/Teacher permissions and Teacher View (including Calendar/Reports access); no provider implementation or business-data mutation changed. Protected data is rendered only after server-confirmed app identity and payload. QA families: AUTH-01/02/03 and DASH-03; TCH-04/CAL-01/RPT-02 are conditional Teacher View regression coverage. These catalog IDs are acceptance identifiers, not claims of staging PASS.

Behavioral checks cover cookie-absent/present root layout, no token serialization, no-cookie skipped bootstrap, returning direct bootstrap, post-login week refresh, login cookie confirmation, stale pre-login 401, expired/revoked/disabled sessions, Teacher View identity, exact session revocation, sign-out vs pending reads and network-error Retry state. The local Chromium runner exercises actual Home React with actual app/auth SQL fixtures for new/returning/expired/revoked visitors, and measures a me-first comparison.

## Performance evidence and limitations

See `measurements.json`. Login Ready means the Sign In button is visible; Dashboard Ready means the authenticated Sign Out button is visible after the full authorized app payload has been accepted. Time starts at browser navigation (`performance.now()`); each case uses a fresh context, the same production-mode browser bundle configuration, loopback server and fixed 150ms API delay. One warmup plus three measured samples per case. Cookie presence is supplied by the local HTML harness using the same rule as RootLayout; layout behavior is tested separately. This benchmark does not measure vinext SSR, real TLS/DB/edge/network latency or real staging performance.

Returning users retain the same one-app-request path, so no systematic Dashboard speedup is claimed. New visitors avoid the failed app request. Expired/revoked cookies retain the one-request validation path. The me-first experiment is evaluated for returning users only.

Staging deployment and real staging/browser/provider QA: NOT RUN. No merge, deployment, migration, production or real provider/data action was performed. Notion writeback is pending; this task's report is stored in the application PR, without external document edits.

## Reproduction

`node scripts/measure-session-bootstrap.mjs` (requires installed Playwright and `/usr/bin/chromium`; set `PLAYWRIGHT_MODULE` or `QA_OUTPUT_DIR` when needed). The baseline is pinned in the runner. All API/database activity is synthetic and local.

Additional integration limit: standalone `vinext start` cannot load this Cloudflare-bound application in ordinary Node (`cloudflare:workers` URL scheme). A local Vite/workerd smoke attempt was blocked by the pre-existing persisted Durable Object `_cf_ALARM` schema mismatch. No local storage reset or migration was performed. The passing production build and independent actual-React/SQL browser runner do not establish production SSR/cache behavior; verify that separately on the staging deployed SHA.

## Validation

- Focused auth/layout/app-refresh behavior: 47/47 PASS (includes the final fixed-expiry preservation test).
- Full `npm test`: 1811/1811 PASS, zero failures/skips, about 254 seconds; the extra fixed-expiry test was added after that run had loaded the auth file and passed in the final focused run. Initial attempts encountered missing locked dependencies/SQLite CLI and restricted native workerd execution; dependencies were installed from the lock, the matching SQLite CLI was unpacked in `/tmp`, and the successful full run used local workerd access. No application migration was executed.
- Standalone `npm run build`: PASS. Lint: zero errors, two existing warnings (`editAttendance`, `selectedMeetings`).
- Diff whitespace and conflict-marker checks: PASS.
- Production source changes: only `app/layout.tsx`, `app/page.tsx`, `lib/session-presence.tsx`. Other changed files are behavior tests, the reproducible local benchmark and this evidence.

## Measured medians (milliseconds)

| Path | Before | After |
| --- | ---: | ---: |
| new | 460 | 279 |
| returning | 476 | 491 |
| expired | 483 | 462 |
| revoked | 494 | 393 |

Sequential me-first returning Dashboard median: 552ms. These are three-sample local measurements; raw ranges and request paths are retained in JSON. Small variations in unchanged returning/expired/revoked paths do not establish a performance improvement or regression. New visitors make zero API requests instead of one unauthorized app request. Actual Home browser Retry, Sign Out and signed-out reload checks all passed.
