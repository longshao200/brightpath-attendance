# Required two-shard validation

`validate.yml` runs the unchanged business suite on two independent Ubuntu runners.
Each installs dependencies, runs inventory/CI guard tests and diff/conflict checks,
lints, builds its own dist and runs its assigned files with Node process isolation.
SQLite CLI, in-memory SQLite, PGlite, provider simulations and native runtime tests
remain mandatory. There is no baseline in routine CI and no experimental workflow.

The stable aggregate check is **Lint, build and test BrightPath**, retaining the
previous job name/id. It uses `always()` and requires successful Node 22 migration
installation and both Node 24 shards, then validates uploaded evidence. Missing
artifacts, wrong SHAs, failed/cancelled tests, unexpected skips/TODOs, duplicate or
missing files/completions, and per-file or total count drift fail validation.
Only the exact existing Windows-only helper skip is approved on Ubuntu.

## Inventory updates, including PR307

The manifest covers all 253 files, including Student QR page revalidation and
`tests/qr-restart-download.test.mjs` for restarted-lesson downloads. Future file additions/removals
fail inventory validation with regeneration guidance; no file can be silently
omitted. Per-file expected counts also detect changes inside an existing file.

After intentional test changes, run a complete local control on Linux with Node 24,
locked dependencies and sqlite3 available, then explicitly review regenerated
assignments, counts and skip identities:

```
npm run build
node scripts/ci/benchmark.mjs baseline
node scripts/ci/balance-shards.mjs /tmp/brightpath-benchmark-baseline/result.json
node scripts/ci/benchmark.mjs verify
node --test scripts/ci/validation-contract.test.mjs
node scripts/ci/benchmark.mjs 0
node scripts/ci/benchmark.mjs 1
node scripts/ci/benchmark.mjs aggregate /tmp/brightpath-benchmark-0/result.json /tmp/brightpath-benchmark-1/result.json
```

The opt-in local `baseline` mode deliberately bypasses old inventory checks to
permit regeneration. Routine CI never invokes it. Regeneration requires a complete
successful control from the current file inventory with exact skip evidence.
Commit both test-shards.json and test-expectations.json after review. Do not bless
an unexpected skip simply to make CI pass. Expected counts are intentionally
strict; intentional dynamic test-count changes require reviewed regeneration.

Balancing uses longest measured file duration first, assigning to the lighter
shard with deterministic ties. Regenerate the manifest from a complete measured control after inventory changes.
Local weights did not perfectly predict hosted timings; future tuning should use
hosted evidence without changing assertions or coverage.

Artifacts contain raw events, failures, complete per-file timing/counts, exact
skips, source SHA, wall time, CPU/available parallelism/memory and GNU time resource
usage. Peak RSS is not a simultaneous whole-process-tree memory profile. Sum full
GitHub job durations for runner usage; billing rounds jobs and depends on plan.

## Required repository checks

Classic branch protection could not be read: GitHub returned 403 Resource not
accessible by integration. The rulesets list was empty. A repository admin must
verify Settings > Branches/Rulesets before merge. If the existing required check is
`Lint, build and test BrightPath`, no rename is needed. The separate Node 22 check
also retains `Validate migration dependency install (Node 22)`. If settings require
the experimental `Benchmark inventory and results` or another removed check, replace
that requirement with the stable aggregate after this PR's new workflow passes.
No repository settings are changed by this PR.

Historical experiment: run 42591462909 passed all 251 files / 2546 pass / 1 skip.
Control tests 1178.08s; shard tests 608.01s and 398.33s. The full experiment included
a control and is not the runtime/cost of normal validation. See PR308 for the latest
adoption run and outcome; BENCHMARK-RESULTS.md records earlier local evidence only.
