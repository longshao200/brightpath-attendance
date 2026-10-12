# Teacher Archive → Restore → Resend Email repair

Baseline: freshly fetched `origin/main` at `365ca2d5e914befb278d56729a2fab5867a7b648`. Requirements were fetched from Notion Current Requirements, QA Evidence Register, current Main Admin checklist, regression workflows and Development Progress on 12 October 2026 (Asia/Kuala_Lumpur). User scope is Teacher email recovery only.

## Confirmed code defects and limits of evidence

Restore previously always set the Teacher to `PENDING_ACTIVATION`, leaving an existing login account `DISABLED`. Resend then sent an activation invitation; activation could overwrite that existing account's username/password. Restore did not restore original Class ownership until activation. Resend invalidated previous usable links before attempting delivery, had no durable cooldown, and discarded provider message IDs. A malformed successful provider response could still produce an API/UI success.

These are reproduced source/runtime defects, **not proof of the reported inbox failure's production cause**. The deployed SHA, affected Teacher/account IDs, exact recipient, original API response and Resend delivery/bounce/suppression logs were unavailable. External delivery remains **BLOCKED**. No real email was sent.

## Resulting behavior

- Archive disables the Teacher and accounts, revokes sessions and invitation/reset tokens, retaining identity, saved Class/slot team membership and Attendance history. Resend rejects archived Teachers before provider I/O.
- Restore with an existing Teacher account sets both to ACTIVE, restores only unassigned ACTIVE Classes whose `previous_teacher_id` is this Teacher, and preserves username, password hash/salt and session version. It never creates another account or automatically emails.
- Restore without an account returns to pending activation. Resend issues a 24-hour one-time activation link. Existing ACTIVE accounts receive a sign-in email using their existing credentials, without an activation or password-reset token. Password reset remains an explicit separate action.
- Activation refuses any existing account, including legacy restored pending rows, and checks exact expiry in application time as well as the database predicate. Legacy pending+disabled-account rows require administrative Archive/Restore once to repair their status; Resend clearly rejects them rather than overwriting credentials.
- Recipient is read from the saved Teacher email, trimmed and lowercased. Links use configured HTTPS `APP_BASE_URL`, not the incoming request origin.
- A primary-key upsert claims one send per Teacher across Workers. Attempts have a 30-second cooldown; SENDING cannot be automatically reclaimed. UI also prevents simultaneous clicks. Every request uses a provider idempotency key and a 15-second timeout.
- Only a successful provider response with a non-empty message ID is accepted. API returns that ID and persists status/message ID/provider HTTP status/error code. Acceptance means provider acceptance; inbox delivery still requires external evidence.
- Definite rejection retires only the failed new invitation. Prior invitations remain valid on failure. Uncertain delivery (network timeout or malformed 2xx) retains the candidate and prior links until expiry. Successful acceptance retires earlier unused invitations. No passwords or tokens appear in delivery tracking.
- First invitation failure reports that Teacher creation succeeded and email failed. Retry targets that same Teacher. Resend failures return an explicit non-2xx response; missing schema/configuration is 503, cooldown is 429 with Retry-After, provider failure is 502 (provider 429 stays 429). UI never shows success for unconfirmed 2xx responses.

## Migration and operational dependencies

Prepared, **not applied to any external database**:

- SQLite: `drizzle/0016_teacher_access_email_attempts.sql`.
- PostgreSQL: `drizzle-postgres/0020_teacher_access_email_attempts.sql`.

Both schemas/journals include the additive `teacher_access_email_attempts` table. Its Teacher foreign key cascades only operational email tracking on permanent identity deletion. The migration and actual Teacher routes are exercised in local SQLite and embedded PostgreSQL. Existing Calendar migration tests are pinned to their own target migration so adding a later email migration does not change their fixture meaning; Calendar/Zoom implementation is untouched.

Review/apply the appropriate migration before enabling this repair. Email needs staging `RESEND_API_KEY`, `NOTIFICATION_FROM_EMAIL` (or `PASSWORD_RESET_FROM_EMAIL`) and HTTPS `APP_BASE_URL`. Missing setup fails clearly. If a Worker dies with SENDING recorded, inspect the attempt/idempotency key in provider logs before an administrator changes its tracking status; automatic retry is intentionally blocked while acceptance is uncertain.

## Validation and remaining manual checks

Behavior/integration tests execute actual API handlers, SQL, mail request payloads and UI functions/components with a mocked provider. They cover first invite, archived rejection, restored resend, existing credentials, original ownership/team/history, old/expired tokens, permissions, missing setup/schema, provider rejection/unknown response/transport failure, durable cooldown, parallel requests and UI duplicate clicks/error feedback. All provider calls are mocks with `.test` addresses.

After a reviewed staging release, use an explicitly approved QA Teacher and QA inbox. Record deployed SHA, Teacher/account IDs and statuses, target email, request/status/error, tracking attempt ID/provider message ID, provider acceptance/delivery/bounce/suppression and inbox arrival. Verify pending activation vs existing-login sign-in links, unchanged credentials/Class teams/history and one account across retries. **BLOCKED until approved QA inbox and provider evidence are available.** Do not retry unknown acceptance blindly. No merge, deployment, real migration, Calendar/Zoom operation or real email is authorized by this repair run.

Final local validation: lint passed with 6 pre-existing warnings; standalone build passed; diff whitespace and conflict-marker checks passed. All 15 new Teacher behavior/component tests passed. Full `npm test` ran 1,036 tests: 1,034 passed, 2 failed, 0 skipped. Both failures are the unchanged `zoom-evening-booking-runtime.test.mjs` ZOOM_ACCOUNT_1/2 REPLACEMENT schema scenarios (409 received vs 201 expected), independently reproduced on detached main `365ca2d`. They are outside this repair and remain unresolved. The missing SQLite CLI was supplied from Debian's package into ignored `work/` for verification, without a repository/system installation. Extra `tsc --noEmit` reports 50 diagnostics whose file/error signatures match detached main; no new signatures were introduced.
