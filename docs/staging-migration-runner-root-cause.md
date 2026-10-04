# Staging PostgreSQL migration runner root-cause audit

## Source revision check

The reported workflow and verifier both checked out
`246bfd0029f33a82769cb59943ed1b733858d27b`. The verifier could calculate the
expected `0013_zoom_one_off_provider_foundation` hash only by reading that SQL
file, so the successful verifier result proves the file existed in that checkout.
The matching journal entry is index `8`, tag
`0013_zoom_one_off_provider_foundation`, timestamp `1791244800000`, Drizzle
journal version `7`, with statement breakpoints enabled. Drizzle derives the
migration identity by hashing the complete SQL file; the journal does not store
the hash itself.

## Exact silent-skip mechanism

The previous runner delegated entirely to Drizzle's PostgreSQL migrator. That
migrator read the journal, selected only the single database-history row with the
greatest `created_at`, and executed a checked-in migration only when its journal
timestamp was greater than that one frontier. It did not compare every expected
file hash with every recorded hash.

Given that 0013 was present in the checkout and journal, no SQL failed, and its
hash was absent afterward, the only successful no-op path was that the staging
history frontier was at or beyond `1791244800000`. Drizzle therefore skipped
0013 without examining whether its hash was recorded. The runner then printed
success unconditionally because the Drizzle call returned without throwing. It
performed no post-run completeness check.

## Fixed discovery and execution

The runner now validates ordered journal metadata, verifies every journal entry
has a SQL file, rejects unclassified SQL files, hashes the exact SQL contents,
and determines pending work by exact hash membership rather than a timestamp
frontier. Each pending migration runs in a transaction and its history row is
inserted only after every statement succeeds. A final history read must contain
every expected hash before the runner can report verification success.

Five older SQL artifacts predate the repository's approved staging-history
baseline and are intentionally not journal migrations. They are explicitly
classified in `drizzle-postgres/meta/_legacy-untracked.json`; this prevents them
from being silently mistaken for new migrations while ensuring any future SQL
file omitted from the journal fails preflight.

## Staging repair sequence

1. Merge the runner fix to `main`.
2. Manually run **Migrate staging database** from the latest `main`.
3. Verify the log reports `Applying: 0013_zoom_one_off_provider_foundation`,
   `Applied successfully: 0013_zoom_one_off_provider_foundation`, and
   `Remaining unapplied: 0`.
4. Run **Inspect staging migration state**.
5. Confirm `provider_meeting_id_exists`, `provider_status_phase4_states`,
   `provider_identity_index_exists`, and the exact 0013 recorded check are all
   true.
6. Resume Phase 4 staging testing only after those checks pass.

No staging command was run as part of this audit.
