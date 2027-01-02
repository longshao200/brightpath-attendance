import { zoomReferenceMeetingId } from './zoom-slot-reference.mjs';

/**
 * Class Detail Zoom lines: weekly rows that share one meeting on one account are one line.
 * A row that is not healthy keeps its own line, so its weekday stays visible.
 */
export function zoomSlotLines(slotInfo, expectedTopic) {
  const lines = new Map();
  for (const { slot, mapping } of slotInfo) {
    const healthy = mapping?.status === 'ACTIVE' && (mapping.zoom_topic_snapshot === undefined || mapping.zoom_topic_snapshot === expectedTopic);
    const meetingId = healthy ? zoomReferenceMeetingId(mapping.external_resource_id) : '';
    const key = healthy ? `${mapping.provider_account_key ?? ''}:${meetingId}` : `slot:${slot.id}`;
    const weekday = Number(slot.weekday);
    const line = lines.get(key);
    if (!line) lines.set(key, { key, slotIds: [String(slot.id)], weekdays: [weekday], accountKey: mapping?.provider_account_key, healthy, meetingId });
    else {
      line.slotIds.push(String(slot.id));
      if (!line.weekdays.includes(weekday)) line.weekdays.push(weekday);
    }
  }
  return [...lines.values()];
}

/**
 * Every row on a line has the same meeting, but one row's own saved mapping can be missing
 * while the page still shows it from the Class record. Ask for the next row when a row has no link.
 * A refused or failed request (read throws) is not repeated for the other rows.
 */
export async function firstAvailableMeeting(slotIds, read) {
  for (const slotId of slotIds.length ? slotIds : [undefined]) {
    const result = await read(slotId);
    if (typeof result.meetingUrl === 'string') return result;
  }
  return null;
}
