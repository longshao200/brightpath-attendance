# Zoom Schedule Phase 4 schema foundation

This staging-only foundation adds durable one-off provider identity to
`zoom_booking_requests`. It does not make provider API calls or change current
booking behavior.

## Identity and lifecycle

An Extra or Replacement can now retain the exact account-qualified identity
`(provider_account_key, provider_meeting_id)`. `provider_meeting_id` is nullable,
has no default, and is not backfilled. A partial unique index applies only when
the meeting ID is non-null, so historical unassigned rows remain valid while two
rows cannot claim the same meeting in the same provider account. The same
meeting ID remains valid in different provider accounts.

The provider lifecycle values are `DISABLED`, `CREATING`, `BOOKED`,
`PROVIDER_MISSING`, `FAILED`, and `CANCELLED`. Existing rows remain `DISABLED`;
this change defines no transitions.

## Host identity decision

No `provider_host_id` column is added. The provider account key selects isolated
credentials, and the account-qualified meeting ID is sufficient for exact
provider get and delete operations. A later creation implementation must choose
an eligible host before calling Zoom, but the returned meeting ID is the durable
resource identity needed for verification, retry, and cleanup. The existing
recurring Class mapping continues to own its separate `zoom_host_id` semantics.

## Migration strategy

SQLite migration `drizzle/0009_zoom_one_off_provider_foundation.sql` uses a
bounded table replacement because SQLite cannot alter the existing provider
status check constraint in place. It copies every existing column without
modifying values, leaves the new meeting ID null, restores existing indexes, and
adds the partial identity index.

PostgreSQL migration
`drizzle-postgres/0013_zoom_one_off_provider_foundation.sql` adds the nullable
column, replaces only the provider status check constraint, and adds the partial
identity index. Drizzle migration history makes each migration run once; neither
migration guesses or derives provider identity.

The recurring `zoom_class_mappings` table and its lifecycle are unchanged.

## Staging command

After review, an operator can apply the PostgreSQL migration to staging with:

```sh
npm run db:migrate:staging
```

The command requires `STAGING_DATABASE_URL`. It is intentionally not run as part
of this implementation.
