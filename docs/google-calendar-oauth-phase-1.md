# Google Calendar OAuth — Phase 1

Phase 1 only connects a Teacher's Google account. It does not create, update,
delete, or synchronize calendar events.

## Cloudflare configuration

Configure these values without committing them:

- `GOOGLE_CLIENT_ID` — secret; the Web application OAuth client ID.
- `GOOGLE_CLIENT_SECRET` — secret; the Web application OAuth client secret.
- `GOOGLE_CALENDAR_REDIRECT_URI` — environment variable (or secret), exactly the
  deployed callback URL, for example
  `https://<brightpath-host>/api/google-calendar/callback`. Register the exact
  same URI on the Google OAuth client.

For Wrangler-managed environments, set secrets with `wrangler secret put` and
set the non-secret redirect URI in the environment-specific Wrangler config.
No values are added to the repository's staging or production configuration by
this change, and this change must not be deployed until the migration and OAuth
client configuration are reviewed.

## Scopes

- `https://www.googleapis.com/auth/calendar.events` is the narrow Calendar
  scope required by the planned one-way event writer. It does not grant access
  to Gmail, Drive, or Contacts.
- `openid email` permits the callback to retrieve the connected account's email
  for display and confirmation. No broader Google profile scope is requested.

The primary calendar metadata is read once so BrightPath can display its name.
Phase 1 performs no event operation.

## Storage and security

OAuth state is random, stored only as a SHA-256 hash, tied to the authenticated
account, Teacher, and session-token hash, expires after ten minutes, and is
single use. Calendar APIs reject Main Admin actors even when Enter Teacher View
makes their effective role appear to be Teacher.

Access and refresh tokens are server-only database columns. API projections
never include either token, and the implementation does not log them. The
current project has no encryption-at-rest facility, so this phase deliberately
does not add custom application encryption. Database/platform encryption and
strict database access controls are therefore required. Adding managed
application-level encryption is recommended before production use.

Google may omit `refresh_token` on a later authorization. The upsert preserves
the existing non-null refresh token in that case. Disconnect attempts Google
revocation and then deletes the Teacher's connection even if Google's endpoint
is unavailable.
