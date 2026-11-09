# Phase 1 local verification

Source: latest main 92b807969b8e26f0b348e3e832e53823334f23d1.
Environment: Node 24.19.0, Linux 6.18.57, 5 logical CPUs,
availableParallelism 4, total memory 18,882,662,400 bytes.

| Run | Files | Passed | Failed | Skipped | Test wall seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| Existing npm test | 251 | 2546 | 0 | 1 | 275.294 |
| Instrumented control | 251 | 2546 | 0 | 1 | 275.893 |
| Shard 0 | 125 | 1450 | 0 | 0 | 152.432 |
| Shard 1 | 126 | 1096 | 0 | 1 | 139.378 |

Aggregate equivalence PASS: every source file completed exactly once across the
shards; combined tests/pass/fail/skip/cancel counts match the control. Inventory
and aggregate negative checks reject duplicates, missing completions, mismatched
counts, failed runners and different SHAs. Build and lint PASS (two existing lint
warnings). Diff and conflict-marker checks PASS. Application, tests, migrations
and validate.yml are unchanged.

Manifest uses measured per-file durations: 366.008 versus 366.014 summed seconds.
Observed local wall imbalance is 13.054 seconds (9.4% relative to faster shard).
Local shards ran sequentially, not on independent hosted runners. Their sum is
291.809 seconds / 4.863 runner minutes, compared with 4.598 control minutes (+5.8%).
The maximum local shard time is 44.7% below local control time; this is a potential
parallel critical path, NOT a measured two-runner elapsed-time improvement.

Hosted benchmark NOT RUN: CLI authentication is unavailable; the new manual
workflow also requires default-branch registration before feature-ref dispatch.
No hosted cost or speedup is claimed. Actual hosted job elapsed time, total runner
minutes, resource usage and monetary cost remain pending. Dollar cost depends on
repository billing and includes repeated setup/build/lint plus aggregate overhead.

Raw local evidence: /tmp/ci-experiment-full.log,
/tmp/brightpath-benchmark-{baseline,0,1}/{events.jsonl,result.json,stderr.log},
and /tmp/ci-experiment-summary.json. Future hosted runs upload equivalent artifacts
and GNU time resource measurements automatically.
