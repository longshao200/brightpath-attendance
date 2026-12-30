# BrightPath Agent Instructions

Applies to every task in this repository, including Codex, Copilot, and other coding agents. Read this file before editing. It is a workflow contract, **not** evidence that staging behavior is correct.

## Before changing files

1. Confirm current branch, HEAD, clean/dirty state, and latest `origin/main`. Work on a separate task branch. Never make task commits directly to `main`.
2. Read `docs/qa/change-impact-map.md`. Identify the requested module and linked QA cases. Consult only the relevant current BrightPath Notion Project Brain pages, when access is available:
   - [Current Requirements](https://app.notion.com/p/3ea8e92e6ba781d6811df85729bf7aa8)
   - [Decision Log](https://app.notion.com/p/3ea8e92e6ba781148dacd4bd238877ba)
   - [QA & Bugs Evidence](https://app.notion.com/p/3ea8e92e6ba7818fae93d79a695b1f25)
   - [Change Impact & Regression QA Coverage](https://app.notion.com/p/3fc8e92e6ba781779fe0e0235e19e00d)
3. Notion is **not** automatically connected to every agent session. If unreadable, declare that fact, use the last reviewed repository snapshot, inspect current code/tests, and ask for decisions when expected behavior remains ambiguous. Never claim a live Notion sync.
4. Inspect actual code call sites, API paths, data writes, permissions, UI projections, provider integrations, tests, and migrations. Do not infer impact exclusively from a diagram or document.
5. **Before coding**, report a compact Change Impact Assessment: change target, expected rule, direct downstream consumers, conditional integrations, protected invariants, applicable regression case IDs, and validation plan. If a task contradicts a confirmed business rule, stop and request clarification.

## Authority and evidence

- Approved Notion decisions describe **intended behavior**. GitHub branch/commit/diff/CI describe **source state**. Actual staging/runtime and Zoom/Google provider evidence describe **deployed behavior**.
- If facts disagree, report the conflict and its sources; never silently rewrite requirements to match an implementation defect.
- Track these stages separately: requirement confirmed -> source implemented -> PR/CI passed -> deployed to staging -> real staging QA passed -> production released.
- Each QA record requires target environment, deployed SHA, role, timestamp, steps, observed vs expected, and evidence. An older SHA's PASS is STALE for a new deployment until revalidated. Tests/CI green or a UI “Synced” label do not prove real provider QA.
- Never invent results or present NOT RUN/BLOCKED as PASS.

## Core invariants unless explicitly redesigned

- Preserve Class Model V2; stable Weekly Slot IDs; independent weekly-slot Teacher, Platform and provider mapping.
- Edits to future schedules must not rewrite past lesson instances, completed Attendance, or Lesson Notes.
- The Substitute feature is retired (owner decision 2026-10-09): do not add assignment, views or access for it. Keep `lesson_instances.substitute_teacher_id` and saved history readable; it grants no access. Replacement references its exact Regular source. Extra has its own date. Cancel affects only the exact occurrence.
- Archive and Restore are distinct from Permanent Remove; preserve historical Attendance and authorization.
- Zoom Import reuses the exact source account + meeting ID; do not silently create duplicate meetings. Follow the **latest approved** occurrence/class Zoom Restore rules from Notion, including when a fresh verified meeting is required; do not assume that every operation reuses the old meeting.
- Keep Google Calendar ownership and sync behavior unchanged unless explicitly in scope. Cross-view saves must refresh the affected Dashboard, Class Detail, Timetable, Zoom Schedule, Attendance/History without a full-page reload where relevant.
- Enforce Main Admin vs Teacher permissions on the server. Distinguish same-name Students by identity, not text alone.

## Implementation and review gates

- Prefer the smallest semantic fix for bugs; no unrelated refactoring. For new features, define flow, permissions, data impact, integrations, edge cases, backward compatibility, and acceptance tests first.
- Add/update focused behavior-based regression tests for changed contracts, and identify impacted cases from `docs/qa/change-impact-map.md`. Conditional integrations must be explicitly evaluated, not assumed applicable.
- Run focused tests, the full repository tests (`npm test`), `npm run build`, `git diff --check`, and a conflict-marker scan. Record failures honestly; don't label a test PASS if not executed. CI result and staging validation are separate.
- Commit to the task branch and open a Draft PR for review. No auto-merge, migrations, production changes, external provider writes, or deployment without explicit authorization.
- Review the real diff, scope, migration effects, duplicate implementations and merge artifacts. Do not blindly resolve conflicts by choosing Current / Incoming / Both.
- For real provider/staging checks hand off to ChatGPT Work with steps and PASS/FAIL/BLOCKED evidence. Write durable verified decisions/results back to Notion using a connector if available; otherwise state writeback pending.

## Task handoff report

Provide: baseline main SHA, task branch/head, changed files, direct/conditional impact, QA IDs, focused/full/build/diff/marker results, PR/CI status, staging/provider state, blockers, and next approval gate.
