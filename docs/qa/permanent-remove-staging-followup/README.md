# Permanent Remove pending verification after #217 staging deployment

## Task and evidence boundary

Repair branch: `fix/permanent-remove-staging-verification`. Clean preflight and
successful fresh `git fetch origin main`; base
`b23bb5e57c92d6d2a71359ed2bef3789a0a5a748`. PR #217 was externally merged at
2026-10-13 04:47:15 UTC / 12:47:15 MYT. Its local/CI validation does not prove real
Staging deletion QA. Related open PRs were checked; no duplicate removal repair was
found. Notion Current Requirements, Progress and Development Workflow were read.
The user explicitly authorizes this repair/commit/push/Draft delivery here.

Scope: Permanent Remove recovery after failure/reload and readable identity labels
in its existing shared list. No Reports, QR, Recovery UI, Teacher authorization,
transaction cleanup, schema, dependency, workflow or provider changes.

**The real 25 items remain unconfirmed.** The screenshot shows 0 confirmed / 0
failed / 25 pending and an internal identity in the list. User reports the screenshot
was approximately 04:56 UTC / 12:56 MYT. No actual operation UUID, request/response
trace, browser journal, Worker invocation log or Recovery database evidence for
that batch was initially available. A later user-supplied status response is recorded below; no browser journal or DB state was obtained. This report does not assign it a runtime root cause
or declare any item deleted/failed. No real deletion was resubmitted.

## Staging evidence actually obtained

[Workflow 38348136902](https://github.com/longshao200/brightpath-attendance/actions/runs/38348136902),
job 115134190055, completed/success. The checkout log explicitly shows base SHA
above. Deploy staging Worker succeeded at 04:53:25 UTC / 12:53:25 MYT, uploading
`brightpath-attendance-staging`, Worker version
`5f0d4c99-420f-47ab-bd03-4af807c356bc`. See [deployment excerpt](evidence/deployment.log).
This confirms the SHA that workflow deployed, not the currently live version or
any Student operation outcome. Commit workflow listing returned an empty list;
explicit run/job/log lookup supplied the deployment evidence.

The managed environment reports current/enforced restricted networking, no
Cloudflare secret, no outbound provider identity and no Staging administrator
session. No Cloudflare connector is available. GitHub deployment logs are readable;
Cloudflare historical request logs and Staging DB/Recovery state are **BLOCKED**.
The user later supplied sanitized operation/status evidence; underlying DB/Worker
exception and authority rows remain unavailable. No credential/token was printed,
no interactive login, diagnostic workflow, provider mutation or migration was run.

[Read-only diagnosis](READONLY-DIAGNOSIS.md) explains journal/Network/Worker and
parameterized SQL inspection. It explicitly omits `receiptVersion:1` for diagnostic
status reads: #217's missing-operation fence is a write, not strictly read-only.

### New real status evidence and read-only binding/migration review

User-supplied [status evidence](evidence/staging-status-user-reported.json):
operation `90836dd7-5ed2-46ed-b38e-5fde9fba9d6e`, 2026-10-13 13:06:37 MYT /
05:06:37 UTC, HTTP503 / STUDENT_REMOVAL_SCHEMA_NOT_READY / UNCONFIRMED /
splitSafe:false; total408ms/auth218ms. This proves a receipt-read envelope failed,
not that the table is missing, the request timed out or the deletion rolled back.
The envelope includes connect, BEGIN, SET LOCAL search_path/timezone, query and
COMMIT; #217 discards the underlying error. The failure may be the first read or
the re-read after a missing-operation fence; the supplied trace does not show which.

Deployment log HYPERDRIVE=`47275361c2aa4fdfb4a511c87c4e45c5` matches canonical
Wrangler config. It does not establish actual origin/role or migration DB identity.
`getDatabase` selects PostgreSQL via that binding; the adapter pins search_path
to `brightpath, public` inside each transaction. Repository PostgreSQL migration
0022 creates `brightpath.student_removal_operations`; SQLite0018 is a different
database path. Both migrations/journals were prepared by #207, whose PR states
they were not externally applied by that task. Deploy workflow38348136902 does
not migrate; a separate workflow_dispatch migration exists and was NOT run here.
Staging0022 application, relation existence/privileges and actual origin identity
are **NOT CONFIRMED**. Do not infer absence from the available deployment logs.

Current8 production-file changes were reviewed against this new evidence. They
do not solve an unknown database access failure, bypass schema/receipt checks,
mark this503 as FAILED/SUCCEEDED, retry/split any real deletion, or widen authority.
ApiError normalization accepts NOT_REMOVED from the original write only when the
server explicitly proves rejection/rollback; a status503 is never such proof.
These are independently verified source fixes/diagnostics in an undeployed Draft,
not a claimed resolution of the real receipt-access blocker.

## Confirmed source defects, with local before/after evidence

1. Home's actual `ApiError` stores response JSON in **data**. Removal resolution
   expected **body**, unlike the test adapters used by #217. A server-confirmed
   rollback or pre-submit rejection therefore loses NOT_REMOVED/code. If status
   subsequently fails, it becomes indefinite pending instead of confirmed failure.
   The exact base client, actual Home ApiError, real isolated SQL rollback and
   injected status outage reproduce **0 success / 0 failed / 25 pending** on both
   SQLite and PGlite. No originals were removed; zero snapshots/audits were written.
   Fixed client produces **0 success / 25 failed / 0 pending** for that local case,
   retaining the authoritative rollback code and performing no extra status read.
   [Base](evidence/error-contract-base.json), [fix](evidence/error-contract-fix.json).
   This is a proved code defect, **not proof it caused the real Staging batch**.
2. Journal rehydration lived in StudentBulkList. Reload on Dashboard/Reports did
   not resume checks until the list mounted. Exact base Home/Chromium confirms no
   post-reload status request on Dashboard. Fixed Home rehydrates authenticated
   permanent journals at app startup, checks account/context and existing locks,
   and calls checkOnly using original operation/selection; existing bounded
   background polling persists across list unmount and resumes after reload.
3. Reason labels read the current list and fell back to studentId. A committed
   deletion followed by lost response removes that row from GET while status can
   still be unavailable, displaying UUID. Freeze minimal readable names with the
   journal, retain them on safe retry, and recover legacy names through a single
   selected-identity compact query of the authorized receipt's Recovery snapshots.
   No full snapshot/other personal fields are returned. Homonyms remain separate.
   If no authoritative name is available, show “Student name unavailable”, never
   an internal ID. Names do not establish deletion status.
4. Receipt exceptions were all labeled missing schema; untyped permanent status
   errors fell through to generic HTTP400. Distinguish missing table/column from
   transient receipt-read failure, retain pending for unproved reads, and log
   correlated HTTP/code/outcome/duration. Journal keeps last32 sanitized attempts
   per operation (no Student IDs/names/error text). Foreground status recovery now
   consumes a successfully verified fence immediately instead of swallowing it
   and doing redundant rounds. HTTP/auth read errors remain unknown.

The transaction/Recovery snapshot completeness, dependencies, audit,90-day policy,
actor/selection checks, cleanup and original confirmation workflow remain intact.
No Teacher permission was broadened. Status polling never invokes deletion;
only confirmed unfinished items receive a fresh UUID on an explicit safe retry.
Accepted transactions continue through existing Worker waitUntil; receipts survive
page close. A closed browser cannot itself poll; automatic status checks resume on
next authenticated app startup. Cloudflare interruption behavior is not locally
proved and needs historical/live runtime evidence.

## Validation

Local Node24.19.0; real isolated SQLite and PGlite APIs, actual Home React and
Chromium (1440×1000 desktop / 390×844 phone), loopback only. All Students explicitly
synthetic. Tests use fresh local fixtures/schema, never Staging migrations/data.

- Focused **95/95**, full **1273/1273**, zero failed/skipped/cancelled.
- lint **0 errors**,2 unchanged warnings (`editAttendance`, `selectedMeetings`).
- verified Worker build PASS; diff whitespace and conflict scans PASS.
- New regressions:25-item commit/lost response/5xx/restart/Recovery/audit,10 success /
  5 fenced failed /10 pending, retry only5 then recover10 by original receipt;
  pre-submit missing-operation fence; timeout then successful status; actual
  ApiError.data rollback then safe fresh retry; exact legacy snapshot names;
  homonyms, cross-account receipt denial and no identity fallback in real component.
- Existing suites continue to cover Main Admin/Teacher authorization, dependency
  rollback, concurrent operations, restored Students, stale journals/responses and
  all four operation semantics. No production permission/deletion logic was changed.
- Browser base reproduces UUID fallback and no Dashboard refresh recovery. Fixed
  real Home:25 pending during outage,2 homonyms retained, Dashboard reload resumes,
  **1 deletion POST /9 status requests**, one operation identity,25 snapshots/audits,
  one retained Student; no duplicate mutation. A manually closed modal precedes
  navigation; normal all-success modal behavior is covered by existing tests.
- Phone containers stay within390px: group350px atx20, alert/toolbar350px;
  sampled text widths and scroll widths324px, normal whitespace. Reviewed actual
  screenshots (including CSS transition completion), not design previews.

[Desktop pending](evidence/pending-desktop.png) · [Phone pending](evidence/pending-mobile.png)
· [Phone recovered](evidence/recovered-mobile.png) · [Base UUID reproduction](evidence/base-pending-desktop.png)
· [Browser base](evidence/browser-base.json) · [Browser fix](evidence/browser-fix.json).
All success shown in these images is **local synthetic QA**, not the real batch.

Rollback diagnostic timing (single local sample, concurrent validation, not a
benchmark): base SQLite713ms/PGlite667ms with4 failed status reads; fix45ms/87ms
with0 reads. The difference removes the100/200/300ms retry waits when rollback
is already authoritative. No claim is made about actual Staging processing speed.

Commands: `node --test` for focused/full with local `work/bin` SQLite wrapper;
`npm run lint`; `npm run build`; `git diff --check`; conflict scan of changed text.
Repro scripts: `scripts/verify-permanent-removal-staging-browser.mjs` and
`scripts/verify-permanent-removal-error-contract.mjs`. Set QA_SOURCE_ROOT to an
archive of exact base and QA_EXPECT_BASELINE=1 for before checks; QA_OUTPUT_DIR
selects scratch evidence. Neither script targets external URLs; browser outbound
requests are restricted to its loopback origin.

## Delivery stages and outstanding evidence

Source/local checks: PASS. New PR CI is recorded separately in PR/Notion after
push; it is not inferred from local results. This repair is not merged/deployed.
Previous #217 deployment: verified above; real Staging screenshot incident:
user-reported pending, per-item outcome/root cause unresolved. New Staging QA:
**NOT RUN / BLOCKED on deployment and runtime evidence**. Physical phone, real
Worker/Hyperdrive failure/restart, original25 identities/receipt/snapshots and
historical logs are not validated. No real operation, migration, merge or deploy.

See [complete changed-file manifest](files.txt); head SHA and Draft PR link are
recorded in GitHub/Notion so this evidence commit does not self-reference its SHA.
