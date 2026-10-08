# Zoom lifecycle repair after PR #181

Base: freshly fetched `origin/main`, `ecf681ff43dfcdac52e7fe5de828beca9e011647`.
Branch: `repair/zoom-lifecycle-qa`. No schema change or migration is required.
Attendance, Google Calendar, Reports and shared styling are outside this repair.

## Confirmed code defects and changes

- Regular Restore passed a meeting object to an occurrence-array helper. It
  failed even when the exact occurrence still existed. Its fallback rewrote the
  recurring schedule, which is unsafe for an occurrence-only correction. Restore
  now verifies the account-qualified meeting and exact occurrence without any
  series mutation. Missing mappings and missing/changed provider targets remain
  failures, with the BrightPath lesson still cancelled. New cancellations retain
  an immutable target receipt in the existing audit table before DELETE, so an
  occurrence recreated at the same time cannot pass as the original target.
- Archive retained successful cleanup state, but its mapping query omitted that
  state. Retrying a partially successful cleanup unnecessarily required another
  token/delete for the already removed account. It now uses the persisted receipt.
  An ambiguous DELETE 404 is accepted only after GET of the same account/meeting
  confirms absence. Failed cleanup continues to block Class archival and identify
  the failed account. No credential or provider configuration change is made.
- Booking submission restricted authorization to the Class owner and required
  the Class-level platform to be Zoom. It omitted saved Teaching Team membership,
  active Zoom slot assignments, and V2 Classes whose platform lives on the slots.
  Submission and approval now check those exact Class relationships plus existing
  active-Teacher and Zoom Scheduling gates. Replacement source eligibility checks
  its exact slot/account mapping; an audit receipt carries the source occurrence,
  slot, account and meeting through approval. Old date-only requests resolve only
  an unambiguous legacy source, never an arbitrary V2 slot. Existing conservative
  same-day replacement reservation rules remain unchanged.
- Replacement creation copied booking/reschedule notes into the original Regular
  reason, and removal reactivated it without clearing that reason. Zoom removal
  now clears the original's current reason in both SQL and the mutation response.
  The cancelled replacement retains its original date and source ID for audit.
  New reschedule source UUIDs are kept in audit metadata instead of visible notes.
  Non-Zoom replacement reason behavior is unchanged.

## Verification and remaining provider blockers

All executed mutations use isolated in-memory QA fixtures and mocked Zoom
responses. Tests execute the actual route SQL and lifecycle functions, covering
Cancel/Restore success and failures, timeout retry, confirmed absence, identity
changes, two-account partial cleanup, Teacher authorization, legacy and V2 source
selection, and replacement removal with unchanged siblings.

The user confirmed UI observations for `2026 S1/2/3 高中数学`, Teacher Junwei,
Friday class. Archive failed for Account 2 and kept the Class active; Regular
Restore and Teacher booking displayed the reported errors. No staging Class,
slot, occurrence or meeting IDs, provider response codes, credentials or QA
session are available. Do not infer those identities or run against that Class.

Provider staging verification is **blocked** until explicitly QA identities and
response diagnostics are available. The Account 2 provider failure itself is not
diagnosed by the UI message. Local retry correctness does not establish that its
credentials, scopes, host ownership or provider response are correct.

Recovery of an occurrence that Zoom has actually deleted remains **blocked**.
The available public API references do not establish a supported recovery action
for one deleted occurrence. This repair deliberately does not invent such a
request, change a whole recurring series, or report absent targets as restored.
Restore succeeds only when the original provider target is present. Confirm a
supported occurrence-only recovery contract with the QA provider before extending
this path; an absent-target Cancel → Restore round trip is not claimed fixed.

Once QA identities are available, verify both account lanes, Cancel → Restore
against the actual provider, timeout-after-delete reconciliation, partial Archive
retry, and Junwei's Extra/Replacement request and removal. Capture HTTP status and
Zoom code with exact identities, without tokens or meeting secrets. No real
meeting changes, merge or deployment are authorized by this repair.
