# Zoom lifecycle safety and direct-create behavior

Date: 3 October 2026. Scope: staging source only. No deployment, production access, schema change, or migration.

Provider deletion remains restricted to explicit lifecycle intent. Class Archive deletes the exact mapped recurring meeting but retains its mapping as `PROVIDER_MISSING`, including the host identity needed by Restore. Restore activates the BrightPath Class and reuses a still-valid mapping or creates and verifies one new recurring projection when Archive removed it. Permanent Remove remains the only path that deletes both the provider meeting and mapping. Provider reconciliation, missing database rows, recovery differences, and unknown import candidates never delete Zoom meetings.

Zoom Schedule now separates actor semantics. Teacher Extra and Replacement submissions remain `PENDING` requests and do not cover an original Regular lesson until approval. Main Admin uses **Create Zoom Lesson** and, after the same capacity/overlap validation, directly inserts the operational lesson and a `BOOKED` booking. Class selection continues to auto-fill the permanent Class Teacher; no substitute or provider-host inference rewrites that Teacher.

Cancellation is terminal for Extra and Replacement lessons. Cancelling either marks the lesson `CANCELLED`, marks its BOOKED resource record `CANCELLED`, removes it from active occupancy, preserves type and history, and performs existing exact-ID Calendar cleanup. Only cancelled Regular lessons expose Restore; server restore rejects Extra and Replacement.

Cancelling a Replacement resolves its exact `replaces_lesson_id`. If that same Regular occurrence has not ended in Malaysia local time, its existing row changes from `REPLACED` to `ACTIVE` and the existing Calendar reconciliation path is invoked. An ended original remains historical. No Regular row is inserted, no cancelled Replacement is reactivated, and a further Replacement must begin a fresh capacity-checked booking lifecycle.
