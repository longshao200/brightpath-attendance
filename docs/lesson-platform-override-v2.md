# Lesson Platform override — Issue #346

Implementation base: `f04d282` (current main inspected 29 November 2026), incorporating the supplied `7ff3212` baseline on `feature/lesson-platform-override-v2`.

Replacement and Extra use the existing Schedule Lesson modal. Platform replaces Reason; Other has a required per-lesson name. Replacement defaults to its exact source's effective Platform. Extra uses a common active Weekly Slot Platform when available, otherwise the Class Platform. An explicit choice changes only the new lesson. Zoom hands off to the existing request drawer with the chosen Teacher, source, timing and Calendar choice.

## Approved reconciliation with the current architecture

The user explicitly confirmed on 29 November 2026: **preserve current recurring Extra reuse; restore platform selection around it**. This supersedes Issue #346's historical Extra → Zoom new-meeting row. Existing recurring Extra approval, completed Regular + closed Attendance source selection, durable claims, deferred processor, exact occurrence PATCH and verification remain in place. A Class with no eligible recurring Zoom mapping is blocked without a one-off fallback. The existing recurring Extra cancellation/reschedule restrictions remain unchanged.

| Source → choice | Result |
| --- | --- |
| Zoom Regular → non-Zoom Replacement | Read-only exact Zoom identity verification; existing V3 series lock; atomically mark only the original REPLACED and publish its linked Replacement. Preserve provider meeting/account/mapping; release BrightPath occupancy. |
| Zoom Regular → Zoom Replacement | Existing V3 occurrence workflow. |
| Non-Zoom Regular → Zoom Replacement | Freeze source Platform at request submission. Main Admin approval uses the current durable meeting-create service and guarded atomic publication. No provider source mutation. |
| Non-Zoom Regular → non-Zoom Replacement | Existing local scheduling and Calendar lifecycle, with explicit override. |
| Any Class → non-Zoom Extra | Independent lesson with its own Platform and date; Class/Weekly Slots unchanged. |
| Zoom Extra | Existing recurring Extra lifecycle, as confirmed above. |

Update, 15 December 2026: the owner replaced the Zoom Extra source rules above. A one-off Class meeting can now be lent, and a completed Regular is only the fallback. See `docs/zoom-extra-future-regular-loan.md`.

Removing a Zoom-origin non-Zoom Replacement verifies the original provider identity using GET, then restores the same Regular ID. A same-account occupancy conflict blocks the complete removal. Provider transport failure changes neither lesson nor Calendar. Drift leaves a cancelled Replacement and a recoverable REPLACED source through the existing original-Restore retry action. The cancelled Replacement itself cannot be restored.

## Data and release boundaries

Additive source-only migrations: SQLite `0032_lesson_platform_override`, PostgreSQL `0038_lesson_platform_override`. Nullable lesson overrides and frozen booking source Platform have enum/name constraints; Regular lessons retain inherited Platform. No backfill. API/projections resolve lesson → Weekly Slot → Class. Recovery carries override fields; system backup also carries frozen source metadata for existing requests, excluding provider identities from that metadata restore.

Test bootstrap schema and plan digests are regenerated from the current full migration chain using an isolated PGlite database. This does not update any live Test/Staging/Production database or bootstrap receipt. Any later migration or deployment requires its separate gate.

Protected: Class Model V2, stable Weekly Slot IDs, exact Replacement linkage, historical Attendance/QR/Notes, existing Zoom-to-Zoom lifecycle, recurring Extra lifecycle, provider account + Meeting ID, and Google Calendar ownership/preferences/event body. Google event content is unchanged. The original future Calendar event is removed before optional Replacement sync. A successful removal reconciles the original through the existing Calendar lifecycle.

QA families: LES-02, ZM-08, CAL-03, TIM-01, QR-01, HIS-03, RF-01/RF-04, CLS, DASH, REC. Automated validation is local with simulated providers and isolated databases. Real Staging/Zoom/Google QA, migrations, merge and deployment are not part of this implementation run.
