# Two-shard benchmark (experimental)

The manually dispatched `benchmark-two-shards.yml` leaves `validate.yml` untouched.
It runs a complete control and two file shards on three independent Ubuntu runners.
Each builds its own dist, preserves Node's default process isolation/concurrency,
and executes every assigned test without filters or retries.

Latest main at creation: 92b807969b8e26f0b348e3e832e53823334f23d1, 251 test files.
The previous 252-file audit included the unmerged PR307 test file. Inventory is
checked from source, never from a hard-coded historical file count.

Local reproduction (Node 24, dependencies and sqlite3 installed):

```
npm test
npm run lint
node scripts/ci/benchmark.mjs baseline
node scripts/ci/balance-shards.mjs /tmp/brightpath-benchmark-baseline/result.json
node scripts/ci/benchmark.mjs verify
node scripts/ci/benchmark.mjs selftest
node scripts/ci/benchmark.mjs 0
node scripts/ci/benchmark.mjs 1
node scripts/ci/benchmark.mjs aggregate /tmp/brightpath-benchmark-baseline/result.json /tmp/brightpath-benchmark-0/result.json /tmp/brightpath-benchmark-1/result.json
```

Balancing uses longest measured per-file duration first, assigning to the lighter
shard with deterministic ties. The committed manifest records all input durations
and the source SHA; regenerate after additions/removals. Durations include file
setup, whereas individual test times omit some module/process startup work.

Artifacts include raw JSONL events, errors, full per-file summaries, aggregate
counts, wall time, Node/OS/CPU/available-parallelism/memory, and GNU time peak RSS
and CPU usage. CPU totals and peak RSS from GNU time are not a simultaneous
whole-process-tree memory profile. The aggregator rejects failed runners, wrong
SHAs, missing/duplicate files and differing test/pass/fail/skip/cancel counts.

Compare maximum shard wall time against control wall time; compare the sum of
shard times against control time for compute consumption. Job timing through tests
also includes setup/build/lint; use completed GitHub job timestamps for final
runner minutes, including artifact upload and aggregate overhead. Dollar cost
requires the repository's actual plan/rate; do not assume a billable rate.

GitHub requires a workflow_dispatch workflow to exist on the default branch before
it can be dispatched against a feature ref. A draft-only new workflow may therefore
remain unregistered. Do not merge or change the required workflow to bypass this.
Local sequential shard runs validate equivalence but cannot establish two-hosted-
runner elapsed-time savings.
