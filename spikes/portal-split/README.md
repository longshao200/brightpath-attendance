# Phase 2A — Portal Split Technical Spike (TEST-ONLY, LOCAL-ONLY)

Three minimal Workers that prove an independent Teacher frontend, an independent Main Admin frontend and one shared API Worker connected by Service Bindings, on the repository's pinned stack (vinext 0.0.50, Vite 8, `@cloudflare/vite-plugin` 1.37.1, React 19).

None of this is BrightPath business logic. All data is dummy fixtures. Nothing here is deployed.

| Directory | Worker | Built with |
| --- | --- | --- |
| `teacher/` | `brightpath-portal-spike-teacher` — Teacher pages, `/api/*` → `API` binding, own `/_vinext/image` | `vinext build` (own `vite.config.ts`, `app/`, `public/`) |
| `admin/` | `brightpath-portal-spike-admin` — Main Admin pages, same proxy pattern | `vinext build` |
| `api/` | `brightpath-portal-spike-api` — echo, fixture login/session/logout, portal + role authorization, Set-Cookie, `/api/updates` WebSocket via Durable Object | `vite build` with `@cloudflare/vite-plugin` |
| `shared/` | `portal-proxy.mjs` (header stripping + forwarding), `session-cookie.mjs` (host-only cookie format) | imported by the Workers and by `tests/portal-spike-proxy.test.mjs` |

## Run

```bash
npm run spike:portal
```

The runner:

1. Builds the three Workers independently.
2. Creates a throwaway self-signed certificate in `.spike-runtime/`.
3. Starts three separate local `wrangler dev` processes. These run local workerd only: no `--remote`, no deploy.
   - API: `https://localhost:8800`
   - Teacher: `https://teacher.brightpath.test:8801`
   - Admin: `https://admin.brightpath.test:8802`
4. Runs the Node HTTP/WebSocket checks, then the Chromium checks. Chromium maps the hostnames to `127.0.0.1` and pins only this certificate's key.

Every check is recorded as PASS, FAIL or BLOCKED in `.spike-runtime/evidence.json`. The process exits non-zero if any check is FAIL or BLOCKED.

Optional experiments:

- `SPIKE_WRANGLER=toplevel` runs the top-level wrangler 4.144.0 on sanitized copies of the generated configs.
- `SPIKE_UPSTREAM_PROTOCOL=http` reproduces the local scheme rewrite.
- `--skip-build` reuses the existing build output.

Committed evidence: `evidence/`. Report: `docs/architecture/portal-split-spike-report.md`.
