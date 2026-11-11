# Phase 2A — Independent Portal Technical Spike Report

**Status:** local feasibility evidence only. Nothing was deployed, and no real provider, database, staging or production resource was touched.

## 1. Base and branch

| Item | Value |
| --- | --- |
| Base `origin/main` | `afd7f01fc4be830b10a5dc743409a1c5c27f20ac`. Verified; the only change since Phase 1 is the PR #312 merge. |
| Branch | `feature/portal-split-technical-spike` |
| Toolchain | Node 24.22.1, vinext 0.0.50, Vite 8.0.13, `@cloudflare/vite-plugin` 1.37.1 (bundles wrangler 4.92.0), top-level wrangler 4.144.0, React 19.2.6, Playwright with the preinstalled Chromium build 1243 |

**Sources not available:**
- The *Phase 2 Architecture Specification* is not in the repository, and the Notion connector failed to connect in this session (proxy 403). This spike follows the requirements in the task message.
- The Cloudflare Service Bindings documentation page could not be fetched: `developers.cloudflare.com` is not in this session's allowed network hosts.
- Every behaviour below is therefore an **observation from the local runtime**, not a claim taken from documentation.

## 2. Files

**Created**
- `spikes/portal-split/`:
  - `README.md`, `.gitignore`, `tsconfig.json`
  - `shared/portal-proxy.mjs` + `.d.mts`, `shared/session-cookie.mjs` + `.d.mts`
  - `api/{vite.config.ts, wrangler.jsonc, src/index.ts}`
  - `teacher/{vite.config.ts, wrangler.jsonc, worker/index.ts, app/**, public/teacher-mark.png}`
  - `admin/{vite.config.ts, wrangler.jsonc, worker/index.ts, app/**, public/admin-mark.png}`
  - `scripts/run-spike.mjs`
  - `evidence/local-run-wrangler-4.92.0.json`, `evidence/local-run-wrangler-4.144.0.json`
- `tests/portal-spike-proxy.test.mjs`: 6 pure contract tests in the main suite.
- `docs/architecture/portal-split-spike-report.md`: this file.

**Modified**
- `package.json`: adds the `spike:portal` script.
- `eslint.config.mjs`: ignores `spikes/**/dist/**` and `spikes/**/.spike-runtime/**`, which are generated.
- `tsconfig.json`: excludes `spikes`. The spike has its own `tsconfig.json` with Workers runtime types; the root type-check stays at its pre-existing 41 errors.
- `scripts/ci/test-shards.json`, `scripts/ci/test-expectations.json`, `scripts/ci/README.md`: inventory regenerated for the new test file.

**Not modified:** application code, API routes, auth, cookies, CORS/CSRF, schema/migrations, Zoom/Google integrations, `wrangler.staging.jsonc`, `wrangler.test.jsonc`, `worker/index.ts`, deployment workflows.

## 3–5. Builds

| ID | Result | Evidence |
| --- | --- | --- |
| BUILD-TEACHER | **PASS** | `vinext build` run in `spikes/portal-split/teacher`. Routes: `/`, `/classes/:classId`. Output: `teacher/dist/{client,server}` plus a generated `wrangler.json` (Service Binding `API`, assets) |
| BUILD-ADMIN | **PASS** | `vinext build` run in `spikes/portal-split/admin`. Routes: `/`, `/teachers/:teacherId`. Separate `dist` |
| BUILD-API | **PASS** | `vite build` with `@cloudflare/vite-plugin`. Output: `api/dist/brightpath_portal_spike_api/` |

vinext builds from its working directory. With no `package.json` in that directory it changes nothing on disk, and React 19.2.6 needs no upgrade. No invasive changes were needed.

**Toolchain finding:** the plugin writes `"legacy_env": true` into the generated `wrangler.json`. The top-level wrangler 4.144.0 refuses to load that field; the plugin's own wrangler 4.92.0 accepts it.
- The standard run uses wrangler 4.92.0.
- `SPIKE_WRANGLER=toplevel` shows that 4.144.0 runs a copy with only `legacy_env` removed and gives the same results.
- The existing repository deploy path already avoids this by using a hand-written `wrangler.test.jsonc`.

## 6. Service Binding evidence

Standard run (`evidence/local-run-wrangler-4.92.0.json`): **52 PASS, 2 FAIL, 0 BLOCKED**. Same source as base, plus the spike.

| ID | Result | Observation |
| --- | --- | --- |
| SB-01 | PASS | Teacher → API: 200, `application/json`, API response header `x-spike-api` preserved |
| SB-02 | PASS | Admin and Teacher reach the same API Worker (same binding target; same isolate ID observed) |
| SB-03 | PASS | POST JSON body including CJK text and request `Content-Type: application/json; charset=utf-8` unchanged |
| SB-04 | PASS | Query string unchanged (`week`, encoded `t%201`, empty `flag`) |
| SB-05 | PASS | API sees exactly the URL the portal received: `https://teacher.brightpath.test:8801/api/echo?x=1` |
| SB-05b | PASS | **Only with `wrangler dev --upstream-protocol https`.** By default, local wrangler dev hands Workers `http://…` (both the URL and the Origin header) for an `https://` client. The binding itself preserved whatever the portal received. Production edge behaviour is not verifiable locally. |
| SB-06 | PASS | `Host` seen by API = `teacher.brightpath.test:8801`, the browser-facing host. Only `cf-connecting-ip` was added; no `X-Forwarded-*` |
| SB-07 | PASS | Origin preserved; `Origin === new URL(request.url).origin` holds in the API, so the current BrightPath `/api/updates` same-origin rule keeps working through the binding |
| SB-08 | PASS | `Cookie` header forwarded unchanged |
| SB-09 | PASS | 418 `text/plain; charset=utf-8` body and 404 JSON returned unchanged |
| SB-10 | PASS | Two separate `Set-Cookie` headers survive (not merged) |
| SB-11 | PASS | Client `x-brightpath-portal: admin`, `X-BrightPath-Role`, `x-brightpath-actor` stripped; API sees only the portal-set `x-brightpath-portal: teacher`; a spoofed Main Admin login on the Teacher portal is still 403 |
| SB-12 | PASS | **An uncaught API exception arrives in the caller as a thrown error, not as a 500 response.** The portal proxy must catch it; the spike maps it to 502 `API_UNAVAILABLE` |
| SB-13a / SB-13 / CTRL-01 | PASS | Cancellation (portal-side `reader.cancel()`, browser/client disconnect, and the same without a binding) reaches the API **only with compatibility flag `enable_request_signal`**, observed as `request.signal` abort. Without the flag, all three FAIL identically, binding or not |
| SB-14 | PASS | Teacher proxy refuses `/api/admin/*`, Admin proxy refuses `/api/teacher/*` (404, API never called) |
| SB-15 | PASS | API rejects requests without a portal identity (400). Local dev always opens a port; production must have no routes and no workers.dev |
| SB-16 | PASS | API stopped: portal pages still 200; `/api` returns 503 `Worker "…" not found` from the local dev registry (local-only message) |

## 7. Cookie and authentication evidence

| ID | Result | Observation |
| --- | --- | --- |
| AUTH-01 | PASS | `bp_spike_session=<id>; HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`, delivered through the binding |
| AUTH-02 / 03 | PASS | Teacher portal rejects Main Admin login; Admin portal rejects Teacher login (403 `PORTAL_ROLE_MISMATCH`) |
| AUTH-04 | PASS | Each portal authorizes only its own role's resource; no session = 401 |
| AUTH-05 | PASS | A Teacher cookie replayed on the Admin portal = 401 (sessions are bound to the creating portal) |
| AUTH-06 | PASS | Logout revokes the session in the shared API (Durable Object); the old cookie gives 401; the clearing cookie has `Max-Age=0` |
| CK-01 | PASS | Chromium: cookie domain `teacher.brightpath.test` (host-only), HttpOnly, Secure, `Lax`, `/`, not readable by script |
| CK-02 | PASS | Chromium: the Admin host never receives the Teacher cookie (API sees `cookie: null`) |
| CK-03 | PASS | One browser profile holds two independent sessions, one per host |
| CK-04 | PASS | **Negative control:** a deliberately `Domain=brightpath.test` cookie *is* sent to the Admin host. This proves CK-02 can detect sharing |
| CK-05 | PASS | Teacher logout leaves the Admin session intact |

## 8. WebSocket result

Path tested: browser or Node client → portal `/api/updates` → Service Binding → API Worker → Durable Object (hibernation API with a lease stored in the socket attachment and alarm expiry, mirroring `TeacherUpdates`).

| ID | Result | Observation |
| --- | --- | --- |
| WS-01 | PASS | Unauthenticated upgrade gets 401 |
| WS-02 | PASS | Foreign Origin gets 403 (same rule as the current Worker) |
| WS-03 | PASS | 101 handshake, `ready`, `ping` → `pong`, server push after a POST, client close 1000 |
| WS-04 | PASS | Admin socket works; Admin push does not reach the Teacher socket |
| WS-05 | PASS | Teacher session on the Admin live channel gets 401 |
| WS-06a | PASS | Client-driven renewal (the current client reconnects at 55 s of a 60 s lease): a new connection gets a fresh lease |
| WS-06b | **FAIL** | The Durable Object alarm fired and closed the expired socket (`alarms: 2, leaseCloses: 1, openSockets: 0`), but the client never received the 1008 close frame within 9 s |
| CTRL-02 | **FAIL** | **The same happens with no binding at all** (client → API Worker → Durable Object). So this is not caused by the binding |
| WS-08 | PASS | A server-initiated close from the Durable Object *message handler* does reach the client through the binding. Only closes from `alarm()` were lost |
| WS-07 | PASS | Logout blocks new connections (401). Open sockets end at the lease or by client renewal |
| BR-WS-01 | PASS | Chromium on the Admin page: real Origin and cookie, `ready`, `pong`, clean close 1000 |
| BR-WS-02 | PASS | Chromium logged out: connection refused (close 1006; browsers hide the 401) |

**Conclusion:** WebSocket forwarding through a Service Binding **works**. The one failure is a pre-existing pattern of the current `TeacherUpdates` design (alarm-initiated close) that also fails without a binding, on both wrangler 4.92.0 and 4.144.0 locally. Whether the edge delivers alarm-initiated closes is **BLOCKED** (needs staging). Users do not depend on it today: the client renews at 55 s and has a 30 s fallback.

## 9. Static assets, deep links, image endpoint

| ID | Result | Observation |
| --- | --- | --- |
| ST-01 | PASS | Each portal serves only its own page content |
| ST-02 | PASS | Deep links `/classes/dummy-42` and `/teachers/dummy-7` render on the first request (SSR) |
| ST-03 | PASS | The other portal's routes return 404 |
| ST-04 | PASS | `/teacher-mark.png` is 200 `image/png` on Teacher and 404 on Admin. The client JS bundle is 200 on its own portal and 404 on the other |
| ST-05 | PASS | `/_vinext/image` is handled by each portal from its own `ASSETS` and is never proxied. Admin cannot fetch a Teacher-only asset (404). Pass-through only: the paid `IMAGES` transform binding was not exercised |
| BR-01 / BR-02 | PASS | Chromium: deep link, hydration (`useSyncExternalStore` marker), reload on the same route, own image loads, no page errors |
| IND-00 / IND-01 | PASS | Three independent `wrangler dev` processes. Teacher keeps serving pages and API while the Admin process is stopped |

## 10. Remaining technical limitations

1. **Alarm-initiated WebSocket close** is not delivered to the client locally, with or without a binding (WS-06b, CTRL-02). Verify on staging before relying on server-side lease closes.
2. **Production edge is unverified (BLOCKED, local-only by instruction).** This covers the real scheme and Host seen by Workers, real cookie behaviour on the production domain, and the public-suffix status of that domain. Locally, `--upstream-protocol https` was needed for `https` URLs and Origin.
3. **Toolchain version split:** plugin-generated configs (wrangler 4.92.0, `legacy_env`) versus top-level wrangler 4.144.0. Phase 2B needs one deploy path: hand-written configs like `wrangler.test.jsonc`, or aligned versions.
4. **Cancellation** requires the `enable_request_signal` compatibility flag on the API. The current app does not set it.
5. **API exceptions** surface in the caller as thrown errors; every portal proxy must catch them.
6. **Portal identity is a header** trusted only because the API is unreachable except through bindings. Recommended hardening, NOT tested here: per-portal named entrypoints (`WorkerEntrypoint` plus `services[].entrypoint`), so identity comes from the binding itself rather than a header.
7. **Not tested:**
   - hosting the real `app/api/**` route handlers in a separate API Worker (for example a vinext build containing only route handlers)
   - the `IMAGES` binding transform
   - the Cron/Durable Object ownership move
8. **Open product decision:** how *Enter Teacher View* works when Teacher and Main Admin are on different hosts with host-only cookies. Admin sessions are rejected by the Teacher portal in this spike. Needs an approved rule before Phase 2B.

## 11. Recommended final architecture (for review — not approved)

- **Teacher portal Worker** on its own hostname and **Main Admin portal Worker** on its own hostname. Each is built with vinext from its own entry, owns its static assets and `/_vinext/image`, and proxies `/api/*` (including `/api/updates` WebSocket upgrades) to the shared API through a Service Binding:
  - strip every client `x-brightpath-*` header
  - set the trusted portal identity, preferably structurally through a named entrypoint
  - keep the original URL so same-origin checks keep working
  - catch binding exceptions
- **Shared API Worker** with no routes and `workers_dev: false`, reachable only through bindings. It owns authentication, sessions (bound to the portal), and role and portal authorization on every route. It also owns the `TeacherUpdates` Durable Object, Cron, Postgres/Hyperdrive and providers. Add `enable_request_signal` if cancellation matters.
- **Host-only session cookies** (`HttpOnly; Secure; SameSite=Lax; Path=/`, never `Domain`), one per portal host. Logout and revocation stay server-side in the API.
- **Keep the existing live-update design:** client renewal at 55 s; the server lease is a backstop pending the staging check in limitation 1.

## 12. Can the existing vinext stack support this?

**Yes, for the frontend split, based on local evidence.** Two independent vinext 0.0.50 builds on Vite 8 with `@cloudflare/vite-plugin` 1.37.1 produced separate entries, outputs, Worker configs, routing, deep links, asset ownership and Service Binding proxying, with no framework change and no invasive vinext changes.

The open items are production-edge verification, the Phase 2B deploy-config path, moving the real API routes, and the Enter Teacher View rule.
