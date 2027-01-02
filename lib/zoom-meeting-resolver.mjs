import { zoomSeriesReferenceSql } from './zoom-slot-reference.mjs';

// SQL expressions here are column names from the calling query, never request values.
// Use a JOIN so a whole page resolves in one read. The caller owns authorization,
// slot status, calendar dates, reconciliation state and any booking override.
export function meetingReferenceSql(reference, meeting, slot) {
  return `(${reference}=${meeting} OR ${zoomSeriesReferenceSql(reference, meeting, slot)})`;
}

// A direct ID must belong to its anchor for Join, Recording and Extra. An explicit
// series reference names its own slot. Inventory/sync can also verify unanchored IDs.
export function slotMeetingMatchSql(slot, policy = 'strict', mapping = 'm') {
  const ref = 'pm.external_resource_id';
  const id = `${mapping}.zoom_meeting_id`;
  const account = `${mapping}.provider_account_key=pm.provider_account_key`;
  const anchor = `${mapping}.class_slot_id=${slot}`;
  const shared = zoomSeriesReferenceSql(ref, id, slot);
  const exact = `(${account} AND ((${anchor} AND ${ref}=${id}) OR ${shared}))`;
  const reference = `(${account} AND ${meetingReferenceSql(ref, id, slot)})`;
  switch (policy) {
    case 'strict': return exact;
    case 'reference': return reference;
    case 'sync': return `(${reference} OR (${account} AND ${anchor} AND ${ref} IS NULL))`;
    case 'replacement': return `(${exact} OR (${account} AND ${anchor} AND ${ref} IS NULL))`;
    case 'detail':
    case 'schedule': {
      // An old anchor can predate the provider row or have a slot placeholder.
      // An explicit conflicting account or resource must never use that fallback.
      const fallback = `(${anchor} AND (pm.provider_account_key IS NULL OR ${account})
        AND (${ref} IS NULL OR ${ref}='slot:'||${slot}))`;
      // Detail preserves a verified topic for migration recovery. Its projection
      // retains DISABLED, so the UI still withholds the meeting link.
      if (policy === 'detail') return `(${exact} OR ((pm.slot_id IS NULL OR pm.status='ACTIVE') AND ${fallback}))`;
      // Schedule's LEFT JOIN filters out disabled rows. Only a truly absent
      // provider row can inherit the legacy anchor without an active pointer.
      const legacy = `(${fallback} AND (pm.slot_id IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM class_slot_provider_mappings saved_pm
        WHERE saved_pm.slot_id=${slot} AND saved_pm.provider='ZOOM')))`;
      return `(${exact} OR ${legacy} OR (${slot} IS NULL AND ${mapping}.class_slot_id IS NULL))`;
    }
    default: throw new Error('Unknown Zoom slot meeting policy');
  }
}

// Database uniqueness: one provider row per slot, one mapping per account + ID,
// and at most one LINKED direct anchor. Keep missing rows on read-only pages.
export function slotMeetingJoinSql(slot, policy = 'strict') {
  const alias = policy === 'detail' ? 'zcm' : 'm';
  const join = policy === 'detail' || policy === 'schedule' ? 'LEFT JOIN' : 'JOIN';
  return `${join} zoom_class_mappings ${alias} ON ${alias}.class_id=c.id AND ${alias}.disposition='LINKED'
    AND ${slotMeetingMatchSql(slot, policy, alias)}`;
}

// Resolve the requested slot or all active Zoom slots in the class. No per-slot
// parameters or queries. Group by slot before deciding whether a loan is possible.
export function classSlotMeetingsSql(selected) {
  return `SELECT ws.id AS slot_id,m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
    ${slotMeetingJoinSql('ws.id')}
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'${selected ? ' AND ws.id=?' : ''}`;
}

export function indexSlotMeetings(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = String(row.slot_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

// Preselect Replacement sources, including slotless legacy lessons. Authorization,
// active slot checks and the exact account + meeting check remain in the outer query.
export function replacementSourceJoinSql() {
  const shared = zoomSeriesReferenceSql('source_pm.external_resource_id', 'source_m.zoom_meeting_id', 'li.class_slot_id');
  return `JOIN zoom_class_mappings source_m ON source_m.class_id=c.id AND source_m.disposition='LINKED'
    AND (source_m.class_slot_id=li.class_slot_id
      OR (source_m.class_slot_id IS NULL AND li.class_slot_id IS NULL)
      OR EXISTS (SELECT 1 FROM class_slot_provider_mappings source_pm
        WHERE source_pm.slot_id=li.class_slot_id AND source_pm.provider='ZOOM'
        AND source_pm.provider_account_key=source_m.provider_account_key AND ${shared}))`;
}
