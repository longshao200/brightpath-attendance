# Zoom Schedule Phase 4 schema gate

## Decision

Phase 4 provider booking must not be implemented against the current staging
schema. The requested pre-implementation inspection found no field that can
safely retain the exact provider meeting identity for an Extra or Replacement
booking. In accordance with the Phase 4 instruction to stop before changing the
schema, no application, provider, calendar, or migration behavior is changed by
this patch.

## Evidence

`zoom_booking_requests` currently retains the selected account in
`provider_account_key`, but it does not retain a Zoom meeting ID or host ID. Its
`provider_status` is constrained to the single value `DISABLED` in both staging
database implementations.

`zoom_class_mappings.zoom_meeting_id` is not a safe substitute. That table owns
the durable identity of a recurring Zoom Class and enforces one linked mapping
per Class. Reusing it for one-off bookings would mix the protected recurring
Class lifecycle with Extra/Replacement lifecycle and could make a one-off
cancellation target the wrong provider meeting.

`zoom_booking_requests.approved_lesson_id` only identifies a BrightPath lesson.
It cannot identify the corresponding provider resource for verification,
idempotent retry, or exact deletion.

## Why the exact provider meeting ID is required

The provider-generated meeting ID, qualified by `provider_account_key`, is the
minimum identity needed to:

- verify the meeting after provider creation and before setting `BOOKED`;
- detect a previously created meeting during an approval retry and avoid a
  duplicate provider meeting;
- delete only the exact Extra or Replacement meeting during cancellation;
- distinguish `PROVIDER_MISSING` from a transient provider failure; and
- preserve the safety rule that absence of a BrightPath mapping is never delete
  intent.

Searching Zoom by topic, date, host, or time is not an acceptable replacement
for persisted identity because those values are not unique and can select an
unrelated provider meeting.

## Minimum schema change requiring approval

The smallest safe extension is to add nullable provider lifecycle fields to
`zoom_booking_requests`:

1. `provider_meeting_id` (`text`, nullable), containing the exact Zoom meeting
   ID returned by create.
2. Expand `provider_status` from `DISABLED` to a lifecycle that can represent at
   least `DISABLED`, `CREATING`, `VERIFIED`, `FAILED`, `PROVIDER_MISSING`, and
   `DELETED`.

The existing `(provider_account_key, provider_meeting_id)` pair then forms the
durable provider identity for a one-off booking. Add a unique partial index for
non-null pairs so the database rejects accidental duplicate ownership. A
separate host ID field is not required if the product continues to derive the
one-off host deterministically from the selected provider account; if approval
may choose among multiple hosts inside one account, `provider_host_id` must also
be persisted.

No change is needed to the recurring `zoom_class_mappings` identity.

## Migration strategy after explicit approval

1. Add nullable fields first; do not backfill or infer meeting IDs from provider
   listings.
2. Preserve all existing rows as `DISABLED`, with a null meeting ID. Historical
   rows must never acquire delete authority through inference.
3. Replace the current `provider_status` check constraint with the approved
   lifecycle values in both SQLite and PostgreSQL staging migrations.
4. Add the account-qualified unique partial index where
   `provider_meeting_id IS NOT NULL`.
5. Update both Drizzle schema declarations to match the migrations.
6. Deploy the schema change to staging before enabling provider creation code.
7. Implement create/verify persistence so the provider ID is recorded before a
   request can become `BOOKED`; on retry, inspect the persisted identity before
   issuing another create.
8. Implement explicit cancellation cleanup using only the persisted qualified
   identity, treating provider 404 as `PROVIDER_MISSING` without searching for
   or deleting any other meeting.

## Deferred implementation scope

The card readability, Teacher parity, account selector, provider creation,
approval recheck, and cancellation changes are intentionally deferred together.
Shipping only the UI/account preference portion would imply Phase 4 safety that
the current persistence model cannot provide and would conflict with the
requirement to implement the three goals together.

No production environment was accessed, no deployment was run, and Wrangler
strict behavior remains untouched.
