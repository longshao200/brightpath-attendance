# Zoom Booking Email Notification

Baseline main: `8bfdbf9fa8a9bc97121121ba49817831d5873232` (merged PR #258).
Feature branch: `feature/zoom-booking-email`. Requirements/decisions, QA register
and impact map were read through the Notion connector before implementation.

## Behavior and scope

A newly inserted Teacher approval-required booking schedules one background
notification after the booking + source audit transaction commits. The hook is
at the common PENDING save boundary (Extra and Replacement today), rather than
inside a specific lesson-type workflow. Main Admin immediate bookings, rejected
or unauthorized submissions, rolled-back saves, approval/rejection, cancellation
and restore do not generate this notification.

The recipient is the existing active Main Admin account's `recovery_email`, the
same address used by account recovery/bootstrap. Reuse `stagingEmailConfiguration`
and `deliverEmail`: existing RESEND_API_KEY, NOTIFICATION_FROM_EMAIL (with the
existing PASSWORD_RESET_FROM_EMAIL fallback), APP_BASE_URL and staging-only
email restriction. No new provider, secret, environment variable, schema,
migration, cron, or infrastructure is introduced. Existing email callers keep
their current transport behavior; optional idempotency/signal options are used
only by this new notification.

Text and HTML contain Class Name, assigned Teacher, Booking Type, lesson date,
Malaysia time, Zoom Account label, and a review link. HTML values are escaped.
No meeting credentials, auth token or approval capability is embedded. Main
Admin must sign in; the URL opens the request's week and detail Sheet from the
authoritative schedule response. Opening it performs no approve/reject/provider
mutation. Teachers cannot use the link to gain approval access. Already-handled
links do not reopen the Sheet on background refresh.

## Duplicate and failure behavior

`INSERT ... ON CONFLICT(id) DO NOTHING` plus the first batch result's affected
row count is the permanent dedupe gate: only the worker that inserts one new row
schedules a notification. Sequential retries return existing requests without
sending; concurrent retries that both pass the initial lookup still produce
one winning insert. A new booking ID produces a new notification. No in-memory
cache, cooldown, or recipient-wide throttle can suppress a different request.

Resend additionally receives `Idempotency-Key: zoom-booking-pending/<bookingId>`.
[Resend's key retention](https://resend.com/docs/dashboard/emails/idempotency-keys)
is 24 hours; this is defense in depth, not the permanent application dedupe gate.

The existing Workers `waitUntil` pattern keeps delivery outside the response
path, with a 15-second provider request deadline. Configuration, missing recipient,
DB, HTTP, network and malformed acknowledgement failures are contained and logged
without recipient/provider payloads. Booking status and success response remain
PENDING/201. A slow provider cannot block them. No automatic resend after an
unknown result: the first attempt might already have delivered. This is a
best-effort notification, not a durable retry/outbox service or proof of inbox
delivery. [Workers background-task limits](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil)
still apply. No real Resend email was sent during implementation.

## Impact and evidence

Direct: Teacher booking PENDING insert, shared Resend transport's optional
options, Main Admin email-link navigation and Zoom Schedule selection.
Conditional: existing staging email configuration/provider availability. Protected:
Zoom lifecycle/provider verification, Replacement source identity, Cancel/Restore,
Google Calendar ownership/sync, permission checks, automatic cross-view refresh,
Class V2 slots and historical Attendance/Notes. QA: ZM-01/04/08, RF-01/04,
AUTH-03, CAL-05, HIS-03.

Automated coverage:

- Actual booking routes + actual mail service/shared transport with mocked Resend,
  SQLite and PostgreSQL/PGlite: Extra/Replacement; complete escaped content and
  recipient; same-ID sequential and controlled concurrent submissions; new-ID
  notification; failed saves; unauthorized Teacher; Main Admin direct booking;
  provider HTTP/network/unconfirmed response; missing configuration/recipient;
  response while provider is blocked. New focused file: 13/13 PASS.
- Combined focused group with existing Teacher access Resend and protected
  lifecycle/import regressions: 78/78 PASS, zero skips/failures.
- Real Chromium Home + password Login + schedule handlers: logged-out Admin,
  signed-in Admin and Teacher PASS. Future-week request opens automatically for
  Admin and stays PENDING; Teacher review POST remains 403. No Zoom call occurs.
  Browser harness uses isolated accounts/provider fixtures, blocks external
  traffic and shims an unused report-worker asset and Calendar connection read.

Reproduce:

```sh
node --test tests/zoom-booking-email.test.mjs
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node scripts/test-zoom-booking-email-browser.mjs
```

Final full suite: **1,957/1,957 PASS**, zero failures/skips. Explicit build PASS;
lint PASS with the same two existing unused-variable warnings. `git diff --check`
and tracked/untracked conflict-marker scan PASS. Main remained at the baseline
SHA after a second fetch. Source/local validation: 19 October 2026, Asia/Kuala_Lumpur.
Additional TypeScript check reports 39 existing errors on both the feature and
an independent latest-main worktree; normalized diagnostics are identical (line
coordinates and union display order ignored). No diagnostic is added by this
feature. A legacy no-reload source assertion was narrowed to forbid navigation
assignments/reloads while allowing read-only email URL parsing; that contract
group plus notification tests passes 21/21.

Staging/real inbox delivery and deployed login link QA: NOT RUN. Draft PR review
only; no merge or deployment. After separate authorization, verify the deployed
SHA, active Main Admin address and existing sender configuration, then submit
one real Teacher Extra and Replacement, retry each request, check one accepted
email per new ID and verify login-gated review without automatic approval.
