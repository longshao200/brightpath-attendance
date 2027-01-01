# Database latency and module split

Baseline: `9fd62db` (main). Branch: `claude/latency-and-structure`. Notion was not
read; expected behaviour came from this repository. QA families: INF, DASH, RF,
TIM, ZM, HIS. No SQL text, schema, permission, provider or Calendar change.

## Latency

1. `lib/postgres-d1-adapter.ts` waited for each reply before sending the next
   message. It now uses the `pipeline` mode of the installed `pg` client.
   - Reads (`SELECT` only): `BEGIN`, the reads and `COMMIT` go out together.
   - Write batches: `BEGIN` is still awaited, the statements go out together (32
     at a time), and `COMMIT` is sent only after every one has succeeded.
   - Single writes, `WITH` queries and the signed Test runtime are unchanged.
2. Dashboard load (`GET /api/app`): Zoom receipts and occurrence pointers are read
   together instead of up to four calls in a row per 192 lessons, lessons without
   a saved ID are not looked up, and removed Attendance joins the existing phase.
3. Dashboard projection: rows are indexed once by lesson or Class instead of
   scanning every Calendar link and session for each lesson.

Local measurements, not staging results:

| Real PostgreSQL 16, 20 ms round trip, median of 15 | Before | After |
| --- | ---: | ---: |
| Single read | 90.0 ms | 45.3 ms |
| Batch of 10 reads | 279.2 ms | 46.9 ms |
| Single write | 89.0 ms | 89.2 ms |
| Batch of 10 writes | 280.4 ms | 90.9 ms |

| Dashboard load, 74 Classes, SQLite, 45 ms per database call | Before | After |
| --- | ---: | ---: |
| Main Admin: calls in sequence | 24 | 8 |
| Main Admin: one timed load | 1300 ms | 489 ms |
| Teacher: calls in sequence | 26 | 11 |
| Teacher: one timed load | 1349 ms | 628 ms |

The second table holds the cost of a call constant, so it excludes the adapter
change. Both versions returned the same payload apart from seed timestamps.

    PIPELINE_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres \
      node scripts/measure-postgres-pipeline.mjs

## Structure

`app/page.tsx` (4,319 lines) is now the Home component plus `components/home/*`.
`app/api/app/route.ts` (2,800 lines) keeps POST; its helpers and GET are in
`lib/app-api/*`. Code moved verbatim and rejoins to the original text.
Tests that read those files as text use `tests/support/app-source.mjs`.

## Before production

Pipelining was tested against PostgreSQL directly, NOT through Cloudflare
Hyperdrive. On staging, check sign-in, a dashboard load, Save Class and a Finalize,
and watch for `Connection terminated` errors. To switch it off, set `pipeline` to
`false` in `createClient`: statements then wait for each other as before.
