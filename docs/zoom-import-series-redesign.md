# Zoom recurring-series import redesign

Date: 3 October 2026. Scope: staging source only. No deployment, production access, schema change, or migration.

The old import rendered the provider list as a flat meeting collection. It normalized occurrences inside a detailed meeting, but did not collapse multiple provider rows that resolved to the same recurring parent identity. Creating a Class also initially copied the Zoom topic into Subject, requiring repeated per-card Teacher work.

The redesigned on-demand import resolves `parent_meeting_id` or `recurring_meeting_id` before normalization and groups only by that exact parent ID. It never groups by topic, host, Teacher, weekday, time, or fuzzy similarity. Different one-off IDs remain separate and unsupported recurrence continues to show its safe parser explanation.

Each series card now shows the provider topic, weekly schedule, duration, timezone, exact meeting suffix, host, and the next five occurrences. Host headings are visual organization only and never imply Teacher ownership. Subject remains an explicit BrightPath-only input. A single candidate can select its Teacher, while multiple selected candidates can share one transient bulk Teacher assignment. Every resulting Class independently persists that Teacher in `classes.teacher_id`.

Import uses a deterministic Class mutation ID derived from the exact meeting ID, calls `add_class` with `skipZoomProviderSetup: true`, materializes the normal eight-week BrightPath lesson window, then inserts the exact meeting/Class mapping. Existing LINKED and IGNORED mappings return idempotent states. Existing-Class linking remains explicit, schedule-validated, and now refuses a Class that already has a linked Zoom meeting.

Normal Add Zoom Class is separate. Main Admin must select an active Zoom host explicitly. The backend validates that exact host against current active provider users and never falls back to `users[0]`. Failed setup preserves the BrightPath Class; retry asks for an explicit host again. A successful mapping records `zoom_host_id`. Teacher and host are deliberately independent choices.
