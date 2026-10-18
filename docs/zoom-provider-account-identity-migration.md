# Zoom provider account identity migration

## Scope

This migration introduces the non-secret provider identity `(provider_account_key, zoom_meeting_id)` without implementing account assignment or the Phase 2/3 two-account user experience. The only accepted account keys are `ZOOM_ACCOUNT_1` and `ZOOM_ACCOUNT_2`.

## Legacy backfill evidence

Before this migration the complete provider configuration surface contained exactly one credential triple: `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, and `ZOOM_CLIENT_SECRET`. Every token acquisition and every meeting operation used that single triple; there was no account selector in the schema, provider adapter, import endpoint, or lifecycle service. Therefore every pre-migration `zoom_class_mappings` row was created through the original account and is deterministically backfilled to `ZOOM_ACCOUNT_1`.

No topic, Class, Teacher, host display name, weekday, or time is used during backfill. If mappings were ever inserted outside this repository's application/configuration history, operators must stop before applying the migration and reconcile those rows manually. The migration has no fallback heuristic for ambiguous data.

## SQLite/local strategy

SQLite cannot remove the existing `zoom_meeting_id` primary key in place. `drizzle/0008_zoom_provider_account_identity.sql` therefore performs the required bounded table replacement: it creates an account-scoped replacement table, copies every authoritative legacy mapping with `ZOOM_ACCOUNT_1`, replaces the old table, restores its Class index, and adds the composite provider identity index. The resulting primary key is `(provider_account_key, zoom_meeting_id)`.

The same migration adds nullable `zoom_booking_requests.provider_account_key` with an account-key check. Existing Extra/Replacement requests remain `NULL`; the migration never invents an assignment.

## PostgreSQL/staging strategy

`drizzle-postgres/0012_zoom_provider_account_identity.sql` uses an additive/backfill/constrain sequence: add the nullable mapping column, deterministically backfill legacy rows, make it non-null, add its check, then replace the old primary key with the composite primary key. It adds the same composite unique index for explicit compatibility and query planning.

The booking field is added as nullable with a check constraint. No booking row is backfilled because existing BrightPath-only Extra/Replacement bookings were never provider-backed.

`zoom_booking_requests.provider_meeting_kind` now distinguishes one-off identities from recurring-series references. A recurring meeting ID may appear on multiple Replacement records because same-account Replacements reuse the same source series; the account-qualified unique index continues to protect one-off identities. Cancelled Replacement rows remain unchanged as history.

Live Replacement reservations are keyed by the exact `original_lesson_id`, not only the Class/date. This allows separate Regular occurrences, including same-date Weekly Slots, to remain pending independently while preventing two live requests from claiming the same source. Existing legacy requests retain a null source ID and are handled conservatively by the application.

## Provider configuration

`ZOOM_ACCOUNT_1` resolves only to the legacy credential names. `ZOOM_ACCOUNT_2` resolves only to `ZOOM_ACCOUNT_2_ACCOUNT_ID`, `ZOOM_ACCOUNT_2_CLIENT_ID`, and `ZOOM_ACCOUNT_2_CLIENT_SECRET`. Credentials remain server-only and provider responses expose no credential material.

## Staging application

After configuring all three Account 2 secrets in staging, an operator must explicitly run:

```sh
npm run db:migrate:staging
```

This repository does not run that command automatically and this change does not deploy anything.
