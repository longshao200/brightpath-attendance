# Zoom notification delivery contract

Shared infrastructure for independent pending-request and confirmed-approval PRs.
Both PRs intentionally contain the same helper, schema declarations, migrations
0029/0034 and journal additions; integration must retain one identical copy and
reconcile journal ordering with other account migrations. Neither PR depends on
merging the other's feature code. No migration has been applied remotely.

- Existing Resend transport remains. Real delivery is enabled for `ENVIRONMENT`
  `staging` and `production` (amended 2026-11-29, see
  `production-email-weekly-note-reminder.md`); `test` keeps its sandbox
  transport; unset/unknown environments fail closed with a logged reason.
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
- Approval requires BOOKED provider identity and a persisted ACTIVE or COMPLETED
  (Attendance closed) approved lesson; CANCELLED/REPLACED remain ineligible,
  plus original source audit account still ACTIVE and linked to that Teacher.
  Recipient is that Teacher's registered email. Verified join URL is included
  when the approval path has it; otherwise the email directs signed-in review.
- Notifications run after persistence and cannot roll back booking or Calendar
  sync. Class Model V2, exact account+meeting identity, cancellation and historical
  attendance remain unchanged. QA impact families: ZM,CLS,LES,RF,AUTH,TCH.

Real Resend/inbox and Zoom provider QA requires separately approved staging QA
with deployed SHA and roles recorded. Local simulated providers do not establish
real provider success. Notion writeback remains pending parent coordination.

The strict offline Test bootstrap manifest was repinned using an independently
measured PGlite catalog. Only the new ledger objects were added; all historical
SQL hashes and journal entries were preserved. Schema fingerprint:
e749386e3d1d89df5abcd3fec1f86b633f083a333861bb1ab7367e5487461dbf.
Offline replay records 34 artifacts / 28 journal entries / 33 empty application
tables and safely repeats without initialization. No real Test initialization
was executed. Combined feature integration must regenerate this catalog pin
from the combined schema rather than selecting one feature's manifest.

Future Test runtime setup retains its exact reviewed plan identity, signing and
role/quarantine guards. Existing plan/policy consumers share central constants;
this branch adds only signed SELECT/INSERT/UPDATE for the ledger (118 policies
total), with signed DELETE denied. The reviewed plan digest is
27cd705b74f601a9987881718e7bc1418e21617909fd22562bb84fc90e2c8e0e.
Integration must recompute both the combined plan pin and exact policy count.
No runtime role, signing key or real Test account was provisioned.
