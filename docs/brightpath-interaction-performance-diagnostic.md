# BrightPath interaction and performance diagnostic

Date: 2 October 2026. Scope: staging source only. No deployment, production access, credential change, schema change, or migration was performed.

## Baseline and method

The baseline is a source-level request/query trace, backed by focused automated tests. A live staging timing trace was not taken because this workspace does not contain an authenticated browser session and this task must not alter credentials. Consequently, this report does not claim a measured end-user latency reduction.

| Journey | BrightPath API requests | Provider requests | Database/query pattern | Baseline waterfall |
| --- | ---: | ---: | --- | --- |
| Initial Main Admin load | 1 `GET /api/app` | 0 | 13 independent reads already issued with `Promise.all` | Authentication precedes the query group |
| Dashboard → Timetable / Students / Classes / Attendance History / Reports | 0 per client-side navigation | 0 | Uses the existing bootstrap payload | No navigation request |
| Dashboard → Zoom Schedule | 1 `GET /api/zoom-schedule` | 0 | 3 independent reads in `Promise.all` | No provider dependency |
| Open Import from Zoom | 1 `GET /api/zoom-import` | `1` OAuth + `1` user list + `H` host lists + `R` recurring details | 3 reads | Before: host lists and every detail request were serial; then 3 database reads were serial |
| Teacher opens a normal page | 1 `GET /api/app` | Before: 1 Google Calendar status request after bootstrap | Bootstrap query group | Google status was unrelated to most views |

`H` is the number of active Zoom hosts and `R` is the number of type-8 meetings. Before this fix, the provider portion had approximately `2 + H + R` sequential network latency segments. Database mapping, class, and teacher reads added three more sequential segments after the provider work.

## Findings

1. **The Zoom action was updating state, but its only editor was after the complete meeting map.** On a long list, clicking a card near the top placed the response outside the viewport, making a successful click look inert.
2. **Zoom import used two nested serial loops.** Hosts were listed one at a time and recurring meeting details were hydrated one at a time. Correct type-8 detail hydration was therefore also the dominant request waterfall.
3. **A successful import fetched the entire provider list again.** The card could be updated from the mutation result; repeating OAuth, user, host, and detail reads was unnecessary.
4. **The import database reads were independent but sequential.** Mapping, active class, and teacher queries did not depend on one another.
5. **Google Calendar status loaded for every teacher immediately after bootstrap.** It did not block bootstrap, but it was an unnecessary integration request on Dashboard, Timetable, Students, Classes, Attendance, and Reports.
6. **Focus and visibility events could both refresh the large bootstrap endpoint for one tab return.** The handlers now coalesce the paired events.
7. **The bootstrap payload remains broad.** `/api/app` returns data for many screens in one response. Splitting it is a potentially valuable later project, but it is intentionally not part of this focused, low-risk change.
8. **Several bootstrap SQL statements contain correlated count subqueries.** They may become costly with dataset growth. Changing those queries without representative staging query plans would not be high confidence.

## Changes and expected request-flow improvement

The selected card now owns its inline editor. Opening either action focuses the first field, switching cards moves the editor, Cancel collapses it, validation gates confirmation, and the selected card owns retryable error feedback. Mutations have one in-flight guard and visible `Saving…` feedback. A successful link updates the card locally and refreshes only the database-backed Zoom Schedule; it does not reload Zoom provider inventory.

Host meeting-list calls and the global set of recurring-detail calls now use a concurrency ceiling of five. Type-8 hydration remains mandatory, but an individual detail failure is safely logged and falls back to the list representation so other meetings still render. Independent database reads run concurrently.

For `H` hosts and `R` recurring meetings, the import's provider latency depth changes from approximately `2 + H + R` to `2 + ceil(H / 5) + ceil(R / 5)`. For example, 5 hosts and 20 recurring meetings change from 27 provider latency segments to approximately 7. This is a concurrency-model calculation, not a live latency claim; actual time still depends on Zoom response time and rate limiting.

Normal page rendering continues to use BrightPath database state and contains no Zoom provider calls. Google Calendar status is now requested only when a teacher opens Settings. Paired focus/visibility refresh signals are coalesced into one bootstrap refresh.

## Remaining slow areas

- `/api/app` is a deliberate all-screen bootstrap and can return students, classes, rosters, attendance, history, and upcoming lessons even if the current view needs only a subset.
- Client-side navigation is request-free after bootstrap, but changing the dashboard week reloads the broad bootstrap endpoint.
- Attendance history and report data can grow without screen-specific pagination in the bootstrap response.
- Correlated counts in teacher, student, class, and session queries should be reviewed with staging `EXPLAIN` plans and representative row counts before being rewritten.
- The import remains bounded by Zoom rate limits and the slowest batch of five requests. The conservative ceiling avoids replacing a waterfall with an unsafe request burst.

## Verification coverage

Tests cover inline Create and Link editors, placement inside a meeting card, Cancel, switching, keyboard focus, guarded submissions, retained state after failure, local success state, type-8 detail hydration, the five-request ceiling, detail fallback, lazy import loading, unrelated-page isolation, recurrence normalization, and Class Schedule / Zoom Schedule integration.
