# Class Model V2 foundation audit

## Scope and authority

This foundation is additive. A Class remains the enrolment and reporting container. `class_teachers` holds its Teaching Team; `class_weekly_slots` holds stable recurring definitions; `class_slot_teachers` holds explicit per-Slot assignments. If a Class has one or more `ACTIVE` Slots, only those Slots project Regular occurrences. If it has none, the unchanged `classes.weekly_day/start_time/end_time/teacher_id/platform_type` fields remain authoritative. The two sources are never combined.

No data is backfilled by the migration. Legacy Classes therefore retain their behavior until an explicit V2 save or later reviewed backfill. Disabled Slots retain identity and history while stopping future projection. `lesson_instances.class_slot_id` is nullable so historical and Legacy occurrences remain valid.

## Repository audit

| Area | Existing assumption | V2 foundation / retained limitation |
| --- | --- | --- |
| Class schema and create/edit | `classes` contains one teacher, weekday, time and platform; `add_class`/`edit_class` write it. | Additive relationship tables and atomic `db.batch` writes accept `teacherIds` and `weeklySlots`. The first active Slot mirrors into legacy columns for old consumers. |
| Enrolment | Unique `(class_id, student_id)` in `enrolments`. | Unchanged: students enrol once per Class, never per Slot. |
| Teacher access | Most API filters and guards compare `classes.teacher_id`; substitutes have lesson access. | Core Class queries and guards include legacy owner, Teaching Team and Slot Teacher. Main Admin remains unrestricted. Raw relationship CRUD is not exposed. |
| Occurrence projection | `buildEffectiveOccurrences`, `futureRegularDates`, and the rolling materializer use one Class rule. | Both projection paths apply the single authority rule and create independent Slot streams. Stable IDs contain Slot ID. |
| Live Attendance | Session uniqueness is by `lesson_instance_id`; some fallback matching uses class/date/type. | Materialized V2 occurrences are distinct through `lesson_instances.class_slot_id`, and the existing session uniqueness remains occurrence-specific. Date-only fallback remains a Legacy compatibility path and should be removed when all callers submit occurrence IDs. |
| Attendance History / reports / PDFs | Rows aggregate from sessions and lesson instances by Class; roster comes from Class enrolment. | Existing semantics remain safe because no relationship table is joined into totals. Slot identity is carried by new occurrences without changing historical rows. |
| Dashboard / Timetable | Main app projection reads Class schedule fields. | Effective occurrences now expand every active Slot and suppress legacy projection. Existing rendering consumes those occurrence rows unchanged. |
| Google Calendar | Calendar mapping is per materialized lesson instance, with Teacher credentials. | Multiple Slot streams work through distinct lesson instances. This foundation does not rewrite reconnect, tombstone, or cleanup behavior. |
| Zoom recurring mapping / Schedule | `zoom_class_mappings` enforces one linked mapping per Class and Zoom routes still read Class schedule fields. | Existing Zoom lifecycle is intentionally preserved. `class_slot_provider_mappings` supplies a provider-neutral, Slot-qualified future target; no automatic mapping conversion occurs. Zoom Schedule/Import must adopt it in a separate reviewed lifecycle change. |
| Archive / restore | Class status controls operational availability and future provider reconciliation. | Unchanged. Slots are operationally unavailable with an archived Class; Slot disable is distinct and materialization cancels only unfinalized future rows. |
| Extra / Replacement / cancellation | One-off `lesson_instances` rows; replacements reference an exact materialized lesson where available. | Unchanged and not converted into Slots. Nullable Slot identity leaves exact source linkage available for V2 Regular occurrences. |
| SQLite / PostgreSQL | Drizzle schemas and reviewed SQL migrations are maintained separately. | Both receive equivalent additive tables, constraints, indexes, and nullable identity columns. PostgreSQL migration is committed but not executed. |

## Integrity and lifecycle rules

* Foreign keys prevent orphan Slots and relationships; composite unique indexes prevent duplicate Team and Slot Teacher rows.
* Slot IDs are generated once and retained across day/time edits. Omitted Slots on a V2 edit are soft-disabled rather than deleted.
* Slot Teachers submitted through the Class API must also be present in the submitted Teaching Team. Teacher-role callers may only assign themselves; Main Admin controls multi-teacher composition.
* Provider identity is separate from schedule fields. The generic mapping has unique Slot/provider and external provider identity constraints.
* Editing a schedule cancels only active future materialized rows no longer in the authoritative rule set. Finalized attendance and historical rows are not rewritten.

## Deferred compatibility work

The existing Zoom class lifecycle remains class-qualified and cannot yet create multiple recurring Zoom meetings for one Class. Google Calendar currently maps individual materialized lessons rather than a provider recurring-series identity. Cancellation/replacement lookup has legacy date-based branches. These are documented boundaries, not parallel scheduling implementations; subsequent work can migrate each provider to `class_slot_provider_mappings` and make all occurrence actions require `lesson_instance_id`/`class_slot_id` without destructive schema changes.
