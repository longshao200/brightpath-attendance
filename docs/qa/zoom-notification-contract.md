# Zoom notification delivery contract

Shared infrastructure for independent pending-request and confirmed-approval PRs.
Both PRs intentionally contain the same helper, schema declarations, migrations
0029/0034 and journal additions; integration must retain one identical copy and
reconcile journal ordering with other account migrations. Neither PR depends on
merging the other's feature code. No migration has been applied remotely.

- Existing staging/test Resend transport and environment restrictions remain.
- Identity is event + request ID + original recipient account ID. Address and
  message payload snapshots are immutable after the first claim.
- Atomic SENDING claims prevent parallel/replay sends. Successful receipt is SENT.
- Transport failures, missing receipt, HTTP408/409/5xx are UNCONFIRMED and never
  automatically resent, including after provider idempotency expiry. Stale
  SENDING claims become UNCONFIRMED on a later attempt after five minutes.
- Definite other 4xx rejection is FAILED; Main Admin can retry at most twice,
  within 23 hours of initial claim and only to the unchanged eligible address.
- Main Admin-only pending_email_retry/status and approved_email_retry/status
  actions return account ID, outcome, attempts and timestamp, never addresses,
  provider response bodies or payloads. Only the event implemented by a branch
  is exposed there. Retrying notifications never creates a Zoom meeting.
- Pending notification requires a saved PENDING request with an original Teacher
  source audit. Recipients are all currently ACTIVE MAIN_ADMIN recovery emails.
- Approval requires BOOKED provider identity and persisted ACTIVE approved lesson,
  plus original source audit account still ACTIVE and linked to that Teacher.
  Recipient is that Teacher's registered email. Verified join URL is included
  when the approval path has it; otherwise the email directs signed-in review.
- Notifications run after persistence and cannot roll back booking or Calendar
  sync. Class Model V2, exact account+meeting identity, cancellation and historical
  attendance remain unchanged. QA impact families: ZM,CLS,LES,RF,AUTH,TCH.

Real Resend/inbox and Zoom provider QA requires separately approved staging QA
with deployed SHA and roles recorded. Local simulated providers do not establish
real provider success. Notion writeback remains pending parent coordination.
