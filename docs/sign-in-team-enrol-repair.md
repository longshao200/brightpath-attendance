# Sign-in and shared-team Enrol repair

Baseline: freshly fetched `origin/main` at `e87690b` (lesson-card UI merged). Scope is authentication/session handoff and enrolment, with no changes to Substitute, provider workflows, deployment or migrations.

## Confirmed code paths

Sign in: Login form → same-origin POST `/api/auth/login` → password/account validation → Teacher activation eligibility → hashed `auth_sessions` token and secure HttpOnly cookie → GET `/api/auth/me` → Home GET `/api/app` → `requireUser` / cookie hash / session version / expiry / active Teacher checks.

The previous form trusted the login POST body immediately. Login could issue a cookie for a disabled, archived, missing or unlinked Teacher, even though `getUser` would reject that identity on the next request. The initial `/api/app` request also retained the same version across a login; its older 401 and unconditional `finally` could overwrite a newly signed-in state/loading indicator. Both behaviors are reproduced in local behavior tests. The repaired form confirms the persisted session before entering Home, blocks duplicate submits, and gives an explicit cookie/session error instead of a silent return. New authentication invalidates earlier bootstrap requests, including their loading/error callbacks. Genuine later 401 responses still clear authentication and explain session loss; network/server failure keeps the retry view. Secure cookie flags and account/session-version/Teacher checks remain enforced.

SQLite additionally compared ISO expiry strings against its space-separated `CURRENT_TIMESTAMP`, incorrectly accepting same-day expired sessions. Compare the stored ISO expiry to a bound UTC ISO time; PostgreSQL coerces this parameter to the existing timestamp column type. Session tests cover expiry and revocation. No schema change is required.

Enrol: Class Detail → Manage Enrolment → POST `/api/app` (`enrol_student`) → Class/Student validation → atomic unique enrolment upsert + authoritative roster → `post` updates shared Class roster/counts → dialog replaces its local roster. This API alone retained an owner-only predicate after the Teaching Team rollout; `class_roster` and removal already used shared Class authorization. The repair uses the same saved-team/legacy-owner/Main Admin guard and rechecks active Class/Student and actor access in the write. Repeating a request remains idempotent. Class responsibility, historical Attendance and existing enrolment identities remain unchanged.

The dialog blocks simultaneous submissions across students, clears stale errors, displays failures with a roster-refresh action, and accepts only a server-confirmed roster. A delayed initial roster read cannot erase confirmed enrolment or newer error state. No full application refresh or F5 is needed after success.

## Validation limits

Tests execute actual session/login/identity SQL with synthetic password boundaries, actual enrolment SQL, and real form/roster/bootstrap component callbacks with controlled request order. They cover secure cookie/session round-trip, Teacher eligibility and activation, missing/expired/revoked sessions, old 401/network responses, cookie rejection and duplicate submits; team/owner/Admin versus unrelated/substitute-only access, FIXED/TEAM history preservation, authorization/status changes during a write, confirmed roster updates and stale reads.

These tests prove local defects and repaired behavior. Without staging request/session evidence they do not attribute every reported sign-in failure to a particular defect. After a separately approved deployment, verify sign-in → `/auth/me` → `/app` status sequence, cookie presence/acceptance (never record its value), active account/Teacher status, and team-teacher Enrol request/response plus visible roster/count update in one browser round. Real staging credentials, browser cookie policy and backend deployment/schema state remain unverified. No live Zoom/Google Calendar operation, migration, merge or deployment is performed by this repair.
